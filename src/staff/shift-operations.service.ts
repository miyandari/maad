import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OvertimeApprovalStatus, Prisma, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { DecideOvertimeDto, ListShiftOperationsDto, ResolveShiftIncidentDto, SetMonthlyTargetDto } from './dto/staff.dto';

@Injectable()
export class ShiftOperationsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private scope(actor: AuthUser, dormitoryId?: string) {
    const where: Prisma.OvertimeApprovalWhereInput = { universityId: requireUniversity(actor) };
    if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    else if (dormitoryId) where.dormitoryId = dormitoryId;
    return where;
  }

  async overtime(actor: AuthUser, q: ListShiftOperationsDto) {
    const where = this.scope(actor, q.dormitoryId);
    if (q.userId) where.userId = q.userId;
    if (q.pendingOnly) where.status = OvertimeApprovalStatus.PENDING;
    const [items, total] = await Promise.all([
      this.prisma.overtimeApproval.findMany({ where, orderBy: { requestedAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.overtimeApproval.count({ where }),
    ]);
    const ids = [...new Set(items.map(x => x.userId))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
    const byId = new Map(users.map(x => [x.id, x]));
    return { items: items.map(x => ({ ...x, user: byId.get(x.userId) ?? null })), total, page: q.page, limit: q.limit };
  }

  async decideOvertime(actor: AuthUser, id: string, dto: DecideOvertimeDto) {
    if (actor.role !== Role.SYSTEM_MANAGER && actor.role !== Role.DORM_SUPERVISOR) throw new ForbiddenException();
    const item = await this.prisma.overtimeApproval.findFirst({ where: { id, ...this.scope(actor) } });
    if (!item) throw new NotFoundException('درخواست اضافه‌کاری پیدا نشد');
    if (item.status !== OvertimeApprovalStatus.PENDING) throw new BadRequestException('این درخواست قبلاً تعیین تکلیف شده است');
    const status = dto.approve ? OvertimeApprovalStatus.APPROVED : OvertimeApprovalStatus.REJECTED;
    const result = await this.prisma.overtimeApproval.updateMany({ where: { id, status: OvertimeApprovalStatus.PENDING }, data: { status, decidedById: actor.id, decidedAt: new Date(), decisionNote: dto.note?.trim() || null } });
    if (!result.count) throw new BadRequestException('درخواست هم‌زمان توسط کاربر دیگری بررسی شده است');
    await this.audit.log({ actor, action: 'shift.overtime_decision', entity: 'OvertimeApproval', entityId: id, universityId: item.universityId, meta: { status, minutes: item.minutes, note: dto.note } });
    return this.prisma.overtimeApproval.findUnique({ where: { id } });
  }

  async setMonthlyTarget(actor: AuthUser, dto: SetMonthlyTargetDto) {
    const universityId = requireUniversity(actor);
    const user = await this.prisma.user.findFirst({ where: { id: dto.userId, universityId, role: { in: [Role.ATTENDANT, Role.DORM_SUPERVISOR, Role.SERVICE_STAFF] } } });
    if (!user) throw new NotFoundException('کارمند پیدا نشد');
    if (actor.role === Role.DORM_SUPERVISOR && user.dormitoryId !== requireDormitory(actor)) throw new NotFoundException('کارمند پیدا نشد');
    const month = new Date(`${dto.month}T00:00:00.000Z`);
    const target = await this.prisma.monthlyWorkTarget.upsert({
      where: { universityId_userId_month: { universityId, userId: dto.userId, month } },
      create: { universityId, userId: dto.userId, month, requiredMinutes: dto.requiredMinutes, note: dto.note, createdById: actor.id },
      update: { requiredMinutes: dto.requiredMinutes, note: dto.note },
    });
    await this.audit.log({ actor, action: 'shift.monthly_target', entity: 'MonthlyWorkTarget', entityId: target.id, universityId, meta: { userId: dto.userId, month: dto.month, requiredMinutes: dto.requiredMinutes } });
    return target;
  }

  async incidents(actor: AuthUser, q: ListShiftOperationsDto) {
    const universityId = requireUniversity(actor);
    const dormitoryFilter = actor.role === Role.DORM_SUPERVISOR ? requireDormitory(actor) : q.dormitoryId;
    // Materialize completed no-show shifts once, so they can be reviewed and resolved like other incidents.
    const completedShifts = await this.prisma.shift.findMany({
      where: { cancelledAt: null, endsAt: { lt: new Date() }, ...(dormitoryFilter ? { dormitoryId: dormitoryFilter } : { dormitory: { universityId } }), ...(q.userId ? { userId: q.userId } : {}) },
      take: 500, orderBy: { endsAt: 'desc' }, include: { presences: { select: { id: true } } },
    });
    for (const shift of completedShifts) {
      if (shift.presences.length) continue;
      const leaveRows = await this.prisma.leaveRequest.findMany({ where: { requesterId: shift.userId, status: 'APPROVED', startsAt: { lt: shift.endsAt }, endsAt: { gt: shift.startsAt } }, select: { startsAt: true, endsAt: true } });
      const totalMinutes = Math.max(0, Math.floor((shift.endsAt.getTime() - shift.startsAt.getTime()) / 60000));
      const leaveMinutes = Math.min(totalMinutes, leaveRows.reduce((sum, l) => sum + Math.max(0, Math.floor((Math.min(l.endsAt.getTime(), shift.endsAt.getTime()) - Math.max(l.startsAt.getTime(), shift.startsAt.getTime())) / 60000)), 0));
      const minutes = Math.max(0, totalMinutes - leaveMinutes);
      if (!minutes) continue;
      const exists = await this.prisma.shiftIncident.findFirst({ where: { shiftId: shift.id, type: 'ABSENCE' }, select: { id: true } });
      if (!exists) await this.prisma.shiftIncident.create({ data: { universityId, dormitoryId: shift.dormitoryId, userId: shift.userId, shiftId: shift.id, type: 'ABSENCE', occurredAt: shift.endsAt, minutes, deductibleMinutes: minutes, note: 'عدم ثبت هیچ ورود یا حضوری برای شیفت تکمیل‌شده؛ زمان مرخصی تأییدشده از غیبت کسر شده است و نیازمند بررسی سرپرست' } });
    }
    const where: Prisma.ShiftIncidentWhereInput = { universityId, ...(q.userId ? { userId: q.userId } : {}), ...(q.pendingOnly ? { resolvedAt: null } : {}) };
    if (dormitoryFilter) where.dormitoryId = dormitoryFilter;
    const [items, total] = await Promise.all([
      this.prisma.shiftIncident.findMany({ where, orderBy: { occurredAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.shiftIncident.count({ where }),
    ]);
    const ids = [...new Set(items.map(x => x.userId).filter(Boolean))] as string[];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
    const byId = new Map(users.map(x => [x.id, x]));
    return { items: items.map(x => ({ ...x, user: x.userId ? byId.get(x.userId) ?? null : null })), total, page: q.page, limit: q.limit };
  }

  async resolveIncident(actor: AuthUser, id: string, dto: ResolveShiftIncidentDto) {
    const where: Prisma.ShiftIncidentWhereInput = { id, universityId: requireUniversity(actor), resolvedAt: null };
    if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    const incident = await this.prisma.shiftIncident.findFirst({ where });
    if (!incident) throw new NotFoundException('مورد باز برای رسیدگی پیدا نشد');
    const updated = await this.prisma.shiftIncident.update({ where: { id }, data: { resolvedAt: new Date(), resolvedById: actor.id, resolutionNote: dto.note.trim(), deductionWaived: dto.waiveDeduction ?? false } });
    await this.audit.log({ actor, action: 'shift.incident_resolve', entity: 'ShiftIncident', entityId: id, universityId: incident.universityId, meta: { note: dto.note, deductionWaived: dto.waiveDeduction ?? false } });
    return updated;
  }
}
