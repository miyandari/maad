import { ForbiddenException, Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { BatchStatus, DisciplineStatus, DisciplineType, RecipientType, Role, SmsStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDisciplineReportDto, ResolveDisciplineReportDto } from './dto/discipline.dto';

@Injectable()
export class DisciplineService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async create(actor: AuthUser, dto: CreateDisciplineReportDto) {
    if (!([Role.DORM_SUPERVISOR, Role.SYSTEM_MANAGER] as Role[]).includes(actor.role)) throw new ForbiddenException();
    const student = await this.prisma.student.findFirst({
      where: { id: dto.studentId, universityId: requireUniversity(actor), assignments: { some: { endedAt: null, ...(actor.role === Role.DORM_SUPERVISOR ? { dormitoryId: requireDormitory(actor) } : {}) } } },
      include: { assignments: { where: { endedAt: null, ...(actor.role === Role.DORM_SUPERVISOR ? { dormitoryId: requireDormitory(actor) } : {}) }, take: 1 } },
    });
    const assignment = student?.assignments[0];
    if (!student || !assignment) throw new NotFoundException('دانشجوی ساکن در خوابگاه شما پیدا نشد');
    const result = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${student.id}))::text AS lock`;
      const previousSmoking = dto.type === DisciplineType.SMOKING
        ? await tx.disciplineReport.count({ where: { studentId: student.id, type: DisciplineType.SMOKING } }) : 0;
      const trigger = dto.type === DisciplineType.SMOKING && previousSmoking === 1;
      const report = await tx.disciplineReport.create({
        data: {
          universityId: student.universityId, dormitoryId: assignment.dormitoryId, studentId: student.id,
          type: dto.type, noticeType: dto.noticeType, description: dto.description.trim(), reportedById: actor.id,
          referredToManager: trigger, managerNotifiedAt: trigger ? new Date() : null,
        },
      });
      if (trigger) {
        const [managers, sender] = await Promise.all([
          tx.user.findMany({ where: { universityId: student.universityId, role: Role.SYSTEM_MANAGER, isActive: true }, select: { id: true, firstName: true, lastName: true } }),
          tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true, role: true } }),
        ]);
        if (managers.length) {
          const batch = await tx.messageBatch.create({
            data: {
              universityId: student.universityId, senderId: actor.id, senderName: `${sender.firstName} ${sender.lastName}`.trim(), senderRole: actor.role,
              body: `توجه: برای دانشجوی ${student.firstName} ${student.lastName} دومین تذکر استعمال دخانیات ثبت شده است. لطفاً موضوع را بررسی و در صورت لزوم به کمیته انضباطی معرفی کنید.`,
              inApp: true, sms: false, audience: { type: 'DISCIPLINE_SMOKING_THRESHOLD', studentId: student.id, reportId: report.id },
              status: BatchStatus.COMPLETED, totalRecipients: managers.length, smsRecipients: 0, smsParts: 0,
            },
          });
          await tx.messageRecipient.createMany({ data: managers.map(m => ({
            batchId: batch.id, recipientType: RecipientType.USER, userId: m.id, name: `${m.firstName} ${m.lastName}`.trim(),
            phone: null, renderedBody: batch.body, smsStatus: SmsStatus.NONE,
          })) });
        }
      }
      return { report, trigger };
    });
    await this.audit.log({ actor, action: 'discipline.create', entity: 'DisciplineReport', entityId: result.report.id, universityId: student.universityId, meta: { studentId: student.id, type: dto.type, smokingThresholdReached: result.trigger } });
    return { ...result.report, managerAlertSent: result.trigger };
  }

  async list(actor: AuthUser, studentId?: string) {
    if (!([Role.DORM_SUPERVISOR, Role.SYSTEM_MANAGER, Role.SENIOR_ADMIN] as Role[]).includes(actor.role)) throw new ForbiddenException();
    const where: any = { ...(studentId ? { studentId } : {}) };
    if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    else where.universityId = requireUniversity(actor);
    const rows = await this.prisma.disciplineReport.findMany({ where, orderBy: { createdAt: 'desc' }, take: 300 });
    const [students, reporters, dorms, counts] = await Promise.all([
      this.prisma.student.findMany({ where: { id: { in: [...new Set(rows.map(r => r.studentId))] } }, select: { id: true, firstName: true, lastName: true, studentNumber: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.reportedById))] } }, select: { id: true, firstName: true, lastName: true } }),
      this.prisma.dormitory.findMany({ where: { id: { in: [...new Set(rows.map(r => r.dormitoryId))] } }, select: { id: true, name: true } }),
      this.prisma.disciplineReport.groupBy({ by: ['studentId', 'type'], where: { studentId: { in: [...new Set(rows.map(r => r.studentId))] }, type: DisciplineType.SMOKING }, _count: { _all: true } }),
    ]);
    const sm = new Map(students.map(x => [x.id, x])); const rm = new Map(reporters.map(x => [x.id, `${x.firstName} ${x.lastName}`.trim()])); const dm = new Map(dorms.map(x => [x.id, x.name]));
    const cm = new Map(counts.map(x => [x.studentId, x._count._all]));
    return rows.map(r => ({ ...r, student: sm.get(r.studentId) ?? null, reporter: rm.get(r.reportedById) ?? null, dormitoryName: dm.get(r.dormitoryId) ?? null, smokingCount: cm.get(r.studentId) ?? 0 }));
  }

  async refer(actor: AuthUser, id: string, note?: string) {
    if (actor.role !== Role.DORM_SUPERVISOR) throw new ForbiddenException();
    const r = await this.prisma.disciplineReport.findUnique({ where: { id } });
    if (!r || r.dormitoryId !== requireDormitory(actor) || !inScope(actor, { universityId: r.universityId, dormitoryId: r.dormitoryId })) throw new NotFoundException();
    if (r.status !== DisciplineStatus.OPEN) throw new ConflictException('این گزارش قبلاً ارجاع یا تعیین تکلیف شده است');
    const updated = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text AS lock`;
      const current = await tx.disciplineReport.findUnique({ where: { id } });
      if (!current || current.status !== DisciplineStatus.OPEN || current.referredToManager) throw new ConflictException('این گزارش قبلاً به مدیر سیستم اطلاع داده شده یا تعیین تکلیف شده است');
      const report = await tx.disciplineReport.update({ where: { id }, data: { status: DisciplineStatus.REFERRED, referredToManager: true, managerNotifiedAt: new Date() } });
      const [managers, sender, student] = await Promise.all([
        tx.user.findMany({ where: { universityId: r.universityId, role: Role.SYSTEM_MANAGER, isActive: true }, select: { id: true, firstName: true, lastName: true } }),
        tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true } }),
        tx.student.findUnique({ where: { id: r.studentId }, select: { firstName: true, lastName: true } }),
      ]);
      if (managers.length) {
        const body = `گزارش انضباطی دانشجوی ${student?.firstName ?? ''} ${student?.lastName ?? ''} از سوی سرپرست به شما ارجاع شد.${note ? ` توضیح: ${note}` : ''}`;
        const batch = await tx.messageBatch.create({ data: {
          universityId: r.universityId, senderId: actor.id, senderName: `${sender.firstName} ${sender.lastName}`.trim(), senderRole: actor.role,
          body, inApp: true, sms: false, audience: { type: 'DISCIPLINE_REFERRAL', reportId: id }, status: BatchStatus.COMPLETED,
          totalRecipients: managers.length, smsRecipients: 0, smsParts: 0,
        } });
        await tx.messageRecipient.createMany({ data: managers.map(m => ({ batchId: batch.id, recipientType: RecipientType.USER, userId: m.id, name: `${m.firstName} ${m.lastName}`.trim(), phone: null, renderedBody: body, smsStatus: SmsStatus.NONE })) });
      }
      return report;
    });
    await this.audit.log({ actor, action: 'discipline.refer', entity: 'DisciplineReport', entityId: id, universityId: r.universityId, meta: { note: note ?? null } });
    return updated;
  }

  async referToCommittee(actor: AuthUser, id: string, note?: string) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const r = await this.prisma.disciplineReport.findUnique({ where: { id } });
    if (!r || r.universityId !== requireUniversity(actor)) throw new NotFoundException();
    const updated = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text AS lock`;
      const current = await tx.disciplineReport.findUnique({ where: { id } });
      if (!current || current.status === DisciplineStatus.RESOLVED) throw new ConflictException('پرونده مختومه شده است');
      if (current.committeeReferredAt) throw new ConflictException('این پرونده قبلاً به کمیته معرفی شده است');
      return tx.disciplineReport.update({ where: { id }, data: { referredToManager: true, committeeReferredAt: new Date(), committeeNote: note?.trim() || null, status: DisciplineStatus.REFERRED } });
    });
    await this.audit.log({ actor, action: 'discipline.committee_refer', entity: 'DisciplineReport', entityId: id, universityId: r.universityId, meta: { note: note ?? null } });
    return updated;
  }

  async resolve(actor: AuthUser, id: string, dto: ResolveDisciplineReportDto) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const r = await this.prisma.disciplineReport.findUnique({ where: { id } });
    if (!r || r.universityId !== requireUniversity(actor)) throw new NotFoundException();
    const updated = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))::text AS lock`;
      const current = await tx.disciplineReport.findUnique({ where: { id } });
      if (!current || current.status === DisciplineStatus.RESOLVED) throw new ConflictException('این پرونده قبلاً مختومه شده است');
      return tx.disciplineReport.update({ where: { id }, data: { status: DisciplineStatus.RESOLVED, decision: dto.decision.trim(), resolvedById: actor.id, resolvedAt: new Date() } });
    });
    await this.audit.log({ actor, action: 'discipline.resolve', entity: 'DisciplineReport', entityId: id, universityId: r.universityId });
    return updated;
  }
}
