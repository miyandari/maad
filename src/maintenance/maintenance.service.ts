import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MaintenanceStatus as S, Prisma, RequestKind, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  ApproveMaintenanceDto, AssignMaintenanceDto, CreateMaintenanceDto, FixMaintenanceDto,
  ListMaintenanceDto, UpdateMaintenanceDto,
} from './dto/maintenance.dto';

@Injectable()
export class MaintenanceService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  scope(actor: AuthUser): Prisma.MaintenanceRequestWhereInput {
    if (actor.role === Role.DORM_SUPERVISOR) {
      return { dormitoryId: requireDormitory(actor), status: { not: S.PENDING_REP } };
    }
    if (actor.role === Role.GENERAL_AFFAIRS) {
      return { universityId: requireUniversity(actor), status: { notIn: [S.PENDING_REP, S.PENDING_SUPERVISOR] } };
    }
    if (actor.role === Role.FACILITIES) {
      return { universityId: requireUniversity(actor), assignedToId: actor.id, status: { in: [S.APPROVED, S.IN_PROGRESS, S.FIXED] } };
    }
    // System Manager and Senior Admin have read-only oversight of every request in their university.
    return { universityId: requireUniversity(actor) };
  }

  private async decorate<T extends { assignedToId: string | null; requestedByStudentId: string | null; roomId: string | null }>(actor: AuthUser, rows: T[]) {
    const showStudent = actor.role === Role.DORM_SUPERVISOR || actor.role === Role.SYSTEM_MANAGER || actor.role === Role.SENIOR_ADMIN || actor.role === Role.GENERAL_AFFAIRS;
    const ids = (f: (r: T) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
    const [users, students, rooms] = await Promise.all([
      ids((r) => r.assignedToId).length ? this.prisma.user.findMany({ where: { id: { in: ids((r) => r.assignedToId) } }, select: { id: true, firstName: true, lastName: true, role: true } }) : [],
      showStudent && ids((r) => r.requestedByStudentId).length ? this.prisma.student.findMany({ where: { id: { in: ids((r) => r.requestedByStudentId) } }, select: { id: true, firstName: true, lastName: true, phone: true } }) : [],
      ids((r) => r.roomId).length ? this.prisma.room.findMany({ where: { id: { in: ids((r) => r.roomId) } }, select: { id: true, number: true, building: { select: { name: true } } } }) : [],
    ]);
    const um = new Map(users.map((u) => [u.id, u]));
    const sm = new Map(students.map((x) => [x.id, x]));
    const rm = new Map(rooms.map((x) => [x.id, x]));
    return rows.map((r) => ({
      ...r,
      assignedTo: r.assignedToId ? um.get(r.assignedToId) ?? null : null,
      requestedByStudent: r.requestedByStudentId ? sm.get(r.requestedByStudentId) ?? null : null,
      room: r.roomId ? rm.get(r.roomId) ?? null : null,
    }));
  }

  async create(actor: AuthUser, dto: CreateMaintenanceDto) {
    if (dto.kind === RequestKind.REPAIR && !dto.category) throw new BadRequestException('category is required for repair requests');
    if (dto.kind === RequestKind.EQUIPMENT && dto.category) throw new BadRequestException('category applies to repair requests only');
    const universityId = requireUniversity(actor);
    const dormitoryId = requireDormitory(actor);
    const r = await this.prisma.maintenanceRequest.create({
      data: {
        ...dto, universityId, dormitoryId, requestedById: actor.id, status: S.SUBMITTED,
        events: { create: { actorId: actor.id, actorRole: actor.role, toStatus: S.SUBMITTED, note: 'ثبت درخواست توسط سرپرست؛ ارسال مستقیم به اداره امور عمومی' } },
      },
    });
    await this.audit.log({ actor, action: 'maintenance.create', entity: 'MaintenanceRequest', entityId: r.id, universityId, meta: { kind: r.kind, category: r.category } });
    return r;
  }

  async updateReturned(actor: AuthUser, id: string, dto: UpdateMaintenanceDto) {
    const req = await this.prisma.maintenanceRequest.findFirst({ where: { AND: [{ id }, this.scope(actor)] } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== S.RETURNED_TO_SUPERVISOR) throw new ConflictException('Only returned requests can be edited');
    const data: Prisma.MaintenanceRequestUpdateInput = {};
    const effectiveKind = dto.kind ?? req.kind;
    const effectiveCategory = dto.category !== undefined ? dto.category : req.category;
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.quantity !== undefined) data.quantity = dto.quantity;
    if (dto.kind !== undefined) data.kind = dto.kind;
    if (effectiveKind === RequestKind.REPAIR && !effectiveCategory) throw new BadRequestException('category is required for repair requests');
    if (effectiveKind === RequestKind.EQUIPMENT) data.category = null;
    else if (dto.category !== undefined) data.category = dto.category;
    await this.prisma.$transaction(async (tx) => {
      await tx.maintenanceRequest.update({ where: { id }, data: { ...data, status: S.SUBMITTED } });
      await tx.maintenanceEvent.create({
        data: { requestId: id, actorId: actor.id, actorRole: actor.role, fromStatus: S.RETURNED_TO_SUPERVISOR, toStatus: S.SUBMITTED, note: 'اصلاح درخواست توسط سرپرست و ارسال مجدد به اداره امور عمومی' },
      });
    });
    await this.audit.log({ actor, action: 'maintenance.revise', entity: 'MaintenanceRequest', entityId: id, universityId: req.universityId, meta: { fields: Object.keys(dto) } });
    return this.get(actor, id);
  }

  async list(actor: AuthUser, q: ListMaintenanceDto) {
    const where: Prisma.MaintenanceRequestWhereInput = {
      AND: [
        this.scope(actor),
        ...(q.status ? [{ status: q.status }] : []),
        ...(q.kind ? [{ kind: q.kind }] : []),
        ...(q.category ? [{ category: q.category }] : []),
        ...(q.dormitoryId ? [{ dormitoryId: q.dormitoryId }] : []),
      ],
    };
    const [items, total] = await Promise.all([
      this.prisma.maintenanceRequest.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
        include: { dormitory: { select: { name: true } }, requestedBy: { select: { firstName: true, lastName: true } } },
      }),
      this.prisma.maintenanceRequest.count({ where }),
    ]);
    return { items: await this.decorate(actor, items), total, page: q.page, limit: q.limit };
  }

  async get(actor: AuthUser, id: string) {
    const r = await this.prisma.maintenanceRequest.findFirst({
      where: { AND: [{ id }, this.scope(actor)] },
      include: {
        dormitory: { select: { name: true } },
        requestedBy: { select: { firstName: true, lastName: true } },
        events: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('Request not found');
    const actorIds = [...new Set(r.events.map((e) => e.actorId))];
    const actors = await this.prisma.user.findMany({
      where: { id: { in: actorIds } }, select: { id: true, firstName: true, lastName: true, role: true },
    });
    const actorMap = new Map(actors.map((a) => [a.id, a]));
    return { ...(await this.decorate(actor, [r]))[0], events: r.events.map((e) => ({ ...e, actor: actorMap.get(e.actorId) ?? null })) };
  }

  async approve(actor: AuthUser, id: string, dto: ApproveMaintenanceDto) {
    return this.transition(actor, id, [S.SUBMITTED], S.APPROVED,
      dto.estimatedCost !== undefined ? { estimatedCost: dto.estimatedCost } : {},
      dto.note || 'تأیید اداره امور عمومی');
  }

  async reject(actor: AuthUser, id: string, note?: string) {
    if (!note?.trim()) throw new BadRequestException('توضیح رد درخواست الزامی است');
    return this.transition(actor, id, [S.SUBMITTED], S.REJECTED, {}, note.trim());
  }

  async returnToSupervisor(actor: AuthUser, id: string, note: string) {
    if (!note?.trim()) throw new BadRequestException('ذکر دلیل بازگشت درخواست الزامی است');
    return this.transition(actor, id, [S.SUBMITTED], S.RETURNED_TO_SUPERVISOR, {}, note.trim());
  }

  /** General Affairs forwards the approved request to a Facilities staff member. */
  async assign(actor: AuthUser, id: string, dto: AssignMaintenanceDto) {
    const req = await this.prisma.maintenanceRequest.findFirst({ where: { AND: [{ id }, this.scope(actor)] } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== S.APPROVED) throw new ConflictException('Only approved requests can be referred to Facilities');
    const user = await this.prisma.user.findFirst({
      where: { id: dto.userId, universityId: req.universityId, role: Role.FACILITIES, isActive: true },
    });
    if (!user) throw new NotFoundException('Facilities staff member not found');
    await this.prisma.$transaction([
      this.prisma.maintenanceRequest.update({ where: { id }, data: { assignedToId: user.id, assignedAt: new Date() } }),
      this.prisma.maintenanceEvent.create({
        data: { requestId: id, actorId: actor.id, actorRole: actor.role, fromStatus: req.status, toStatus: req.status, note: `ارجاع به تأسیسات: ${user.firstName} ${user.lastName}${dto.note ? ' — ' + dto.note : ''}` },
      }),
    ]);
    await this.audit.log({ actor, action: 'maintenance.assign', entity: 'MaintenanceRequest', entityId: id, universityId: req.universityId, meta: { assignedToId: user.id } });
    return this.get(actor, id);
  }

  async addNote(actor: AuthUser, id: string, note: string) {
    const req = await this.prisma.maintenanceRequest.findFirst({ where: { AND: [{ id }, this.scope(actor)] } });
    if (!req) throw new NotFoundException('Request not found');
    if (!note?.trim()) throw new BadRequestException('A note is required');
    const allowed = actor.role === Role.GENERAL_AFFAIRS
      ? ([S.SUBMITTED, S.APPROVED] as S[]).includes(req.status)
      : ([S.APPROVED, S.IN_PROGRESS] as S[]).includes(req.status);
    if (!allowed) throw new ConflictException('Notes can only be added while the request is active in your queue');
    await this.prisma.maintenanceEvent.create({ data: { requestId: id, actorId: actor.id, actorRole: actor.role, fromStatus: req.status, toStatus: req.status, note: note.trim() } });
    await this.audit.log({ actor, action: 'maintenance.note', entity: 'MaintenanceRequest', entityId: id, universityId: req.universityId });
    return this.get(actor, id);
  }

  start(actor: AuthUser, id: string, note?: string) {
    return this.transition(actor, id, [S.APPROVED], S.IN_PROGRESS, {}, note || 'شروع عملیات توسط تأسیسات');
  }

  fix(actor: AuthUser, id: string, dto: FixMaintenanceDto) {
    return this.transition(actor, id, [S.IN_PROGRESS], S.FIXED,
      dto.actualCost !== undefined ? { actualCost: dto.actualCost } : {}, dto.note || 'اتمام عملیات توسط تأسیسات');
  }

  supervisorApprove(actor: AuthUser, id: string, note?: string) {
    return this.transition(actor, id, [S.PENDING_SUPERVISOR], S.SUBMITTED, {}, note || 'تأیید سرپرست و ارسال به اداره امور عمومی');
  }
  supervisorReject(actor: AuthUser, id: string, note?: string) {
    return this.transition(actor, id, [S.PENDING_SUPERVISOR], S.REJECTED, {}, note || 'رد توسط سرپرست');
  }
  confirm(actor: AuthUser, id: string, note?: string) {
    return this.transition(actor, id, [S.FIXED], S.CLOSED, {}, note || 'تأیید نهایی سرپرست');
  }
  reopen(actor: AuthUser, id: string, note?: string) {
    return this.transition(actor, id, [S.FIXED], S.IN_PROGRESS, {}, note || 'اعلام عدم رفع مشکل توسط سرپرست');
  }

  private async transition(
    actor: AuthUser, id: string, from: S[], to: S,
    data: Prisma.MaintenanceRequestUpdateManyMutationInput, note?: string,
  ) {
    const req = await this.prisma.maintenanceRequest.findFirst({ where: { AND: [{ id }, this.scope(actor)] } });
    if (!req) throw new NotFoundException('Request not found');
    if (!from.includes(req.status)) throw new ConflictException(`Cannot go from ${req.status} to ${to}`);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.maintenanceRequest.updateMany({ where: { id, status: req.status }, data: { ...data, status: to } });
      if (res.count === 0) throw new ConflictException('The request changed; reload it');
      await tx.maintenanceEvent.create({ data: { requestId: id, actorId: actor.id, actorRole: actor.role, fromStatus: req.status, toStatus: to, note } });
    });
    await this.audit.log({ actor, action: 'maintenance.transition', entity: 'MaintenanceRequest', entityId: id, universityId: req.universityId, meta: { from: req.status, to } });
    return this.get(actor, id);
  }
}
