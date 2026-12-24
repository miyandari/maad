import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ResidencyStatus, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateGuestVisitDto, ListGuestVisitsDto } from './dto/guest-visit.dto';

@Injectable()
export class GuestVisitsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async create(actor: AuthUser, dto: CreateGuestVisitDto) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const student = await this.prisma.student.findFirst({
      where: { id: dto.studentId, universityId: requireUniversity(actor), status: ResidencyStatus.RESIDENT, assignments: { some: { endedAt: null } } },
      include: { assignments: { where: { endedAt: null }, take: 1 } },
    });
    const assignment = student?.assignments[0];
    if (!student || !assignment) throw new NotFoundException('دانشجوی ساکن پیدا نشد');
    const visitAt = new Date(dto.visitAt);
    if (!Number.isFinite(visitAt.getTime())) throw new BadRequestException('زمان مراجعه معتبر نیست');
    const visit = await this.prisma.guestVisit.create({
      data: {
        universityId: student.universityId, dormitoryId: assignment.dormitoryId, studentId: student.id,
        guestFirstName: dto.guestFirstName.trim(), guestLastName: dto.guestLastName.trim(), relation: dto.relation,
        phone: dto.phone?.trim() || null, nationalId: dto.nationalId?.trim() || null,
        visitAt, durationDays: dto.durationDays, note: dto.note?.trim() || null, issuedById: actor.id,
      },
    });
    await this.audit.log({ actor, action: 'guest_visit.issue', entity: 'GuestVisit', entityId: visit.id, universityId: student.universityId, meta: { studentId: student.id, dormitoryId: assignment.dormitoryId } });
    return visit;
  }

  async list(actor: AuthUser, q: ListGuestVisitsDto) {
    const where: any = { ...(q.studentId ? { studentId: q.studentId } : {}) };
    if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = actor.dormitoryId;
    else where.universityId = requireUniversity(actor);
    if (q.dormitoryId && actor.role === Role.SYSTEM_MANAGER) where.dormitoryId = q.dormitoryId;
    const [items, total] = await Promise.all([
      this.prisma.guestVisit.findMany({ where, orderBy: { issuedAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.guestVisit.count({ where }),
    ]);
    const [students, issuers, dorms] = await Promise.all([
      this.prisma.student.findMany({ where: { id: { in: [...new Set(items.map(x => x.studentId))] } }, select: { id: true, firstName: true, lastName: true, studentNumber: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(items.map(x => x.issuedById))] } }, select: { id: true, firstName: true, lastName: true } }),
      this.prisma.dormitory.findMany({ where: { id: { in: [...new Set(items.map(x => x.dormitoryId))] } }, select: { id: true, name: true } }),
    ]);
    const sm = new Map(students.map(x => [x.id, x])); const um = new Map(issuers.map(x => [x.id, `${x.firstName} ${x.lastName}`.trim()])); const dm = new Map(dorms.map(x => [x.id, x.name]));
    return { items: items.map(x => ({ ...x, student: sm.get(x.studentId) ?? null, issuedBy: um.get(x.issuedById) ?? null, dormitoryName: dm.get(x.dormitoryId) ?? null })), total, page: q.page, limit: q.limit };
  }
}
