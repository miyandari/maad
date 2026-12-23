import { ConflictException, ForbiddenException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { BatchStatus, LateKind, Prisma, RecipientType, Role, SmsStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { addDays, dateOnly, dateStr, todayTehran } from '../common/dates';
import { normalizeMobile } from '../common/phone';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { SYSTEM_TEMPLATES } from '../messaging/system-templates';
import { persianDate, render, smsParts } from '../messaging/text';
import { PrismaService } from '../prisma/prisma.service';
import { CreateLateArrivalDto, ListLateArrivalsDto } from './dto/late-arrival.dto';

/** Default text of the guardian SMS; the senior admin edits the real one in the message templates (key LATE_GUARDIAN). */
const GUARDIAN_SMS = SYSTEM_TEMPLATES.find((t) => t.key === 'LATE_GUARDIAN')!.body;
const STUDENT_SMS = SYSTEM_TEMPLATES.find((t) => t.key === 'LATE_STUDENT')!.body;

type GuardianSms = 'NOT_NEEDED' | 'NOT_YET' | 'STUDENT_SENT' | 'STUDENT_NO_PHONE' | 'SENT' | 'NO_GUARDIAN_PHONE' | 'ALREADY_SENT';

/**
 * Late arrival at the dormitory, recorded by the attendant as excused (موجه) or unexcused (غیرموجه).
 * Each cycle queues one student SMS on the second unexcused record and one guardian SMS on the third.
 */
@Injectable()
export class LateArrivalsService {
  private threshold: number;

  constructor(private prisma: PrismaService, private audit: AuditService) {
    this.threshold = 3; // fixed business rule: second -> student, third -> guardian
  }

  async create(actor: AuthUser, dto: CreateLateArrivalDto) {
    const a = await this.prisma.assignment.findFirst({ where: { studentId: dto.studentId, endedAt: null }, include: { student: true } });
    if (!a || !inScope(actor, { universityId: a.student.universityId, dormitoryId: a.dormitoryId })) throw new NotFoundException('این دانشجو ساکن خوابگاه شما نیست');

    const today = todayTehran();
    const date = dto.date ?? today;
    if (date > today) throw new BadRequestException('تاریخ تأخیر نمی‌تواند در آینده باشد');
    if (date < addDays(today, actor.role === Role.ATTENDANT ? -3 : -30)) throw new ForbiddenException('ثبت تأخیر برای این تاریخ برای نقش شما مجاز نیست');
    const arrivedAt = dto.arrivedAt ? new Date(dto.arrivedAt) : null;
    if (arrivedAt && arrivedAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('ساعت ورود نمی‌تواند در آینده باشد');

    let rec;
    try {
      rec = await this.prisma.lateArrival.create({
        data: {
          universityId: a.student.universityId, dormitoryId: a.dormitoryId, studentId: a.studentId, date: dateOnly(date), arrivedAt,
          kind: dto.kind, reason: dto.reason?.trim() || null, recordedById: actor.id,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('تأخیر این دانشجو برای این روز قبلاً ثبت شده است');
      throw e;
    }
    await this.audit.log({
      actor, action: 'late.create', entity: 'LateArrival', entityId: rec.id, universityId: rec.universityId,
      meta: { studentId: rec.studentId, dormitoryId: rec.dormitoryId, kind: rec.kind, date },
    });

    let guardianSms: GuardianSms = 'NOT_NEEDED';
    let pending = 0;
    if (dto.kind === LateKind.UNEXCUSED) ({ status: guardianSms, pending } = await this.processCycle(actor, a.student, a.dormitoryId));
    const countAfter = pending;
    return { id: rec.id, kind: rec.kind, date, guardianSms, unexcusedSinceLastSms: countAfter, threshold: this.threshold };
  }

  /**
   * Each cycle has three unexcused records: first silent, second queues a student SMS,
   * third queues a guardian SMS and marks all three records as consumed for the next cycle.
   * Excused records never enter this query. Historical rows are retained permanently.
   */
  private async processCycle(
    actor: AuthUser,
    student: { id: string; universityId: string; firstName: string; lastName: string; phone: string | null; guardianPhone: string | null; smsOptOut?: boolean },
    dormitoryId: string,
  ) {
    // Serialize per-student cycle evaluation so two attendants saving at nearly the same
    // time cannot enqueue two student/guardian messages for the same cycle.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${student.id}))`;
      const waiting = await tx.lateArrival.findMany({
        where: { studentId: student.id, kind: LateKind.UNEXCUSED, guardianNotifiedAt: null },
        orderBy: [{ createdAt: 'asc' }, { date: 'asc' }],
        select: { id: true, studentNotifiedAt: true },
      });
      const pending = waiting.length;
      if (pending < 2) return { status: 'NOT_YET' as GuardianSms, pending };

      const [dorm, sender] = await Promise.all([
        tx.dormitory.findUnique({ where: { id: dormitoryId }, select: { name: true } }),
        tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true } }),
      ]);
      const studentName = `${student.firstName} ${student.lastName}`.trim();
      const senderName = `${sender.firstName} ${sender.lastName}`.trim();
      const vars = { studentName, dormitoryName: dorm?.name ?? '', count: String(pending), date: persianDate() };

      // Stage 2: send once when the second unexcused record has been registered.
      if (pending === 2) {
        const secondRecord = waiting[1];
        if (!secondRecord || secondRecord.studentNotifiedAt) return { status: 'NOT_YET' as GuardianSms, pending };
        const phone = student.smsOptOut ? null : normalizeMobile(student.phone);
        if (!phone) return { status: 'STUDENT_NO_PHONE' as GuardianSms, pending };
        const tpl = await tx.messageTemplate.findFirst({ where: { universityId: student.universityId, key: 'LATE_STUDENT' }, select: { body: true } });
        const body = render(tpl?.body ?? STUDENT_SMS, vars);
        const marked = await tx.lateArrival.updateMany({
          where: { id: secondRecord.id, studentNotifiedAt: null, guardianNotifiedAt: null },
          data: { studentNotifiedAt: new Date() },
        });
        if (!marked.count) return { status: 'ALREADY_SENT' as GuardianSms, pending };
        const batch = await tx.messageBatch.create({
          data: {
            universityId: student.universityId, senderId: actor.id, senderName, senderRole: actor.role,
            body, inApp: false, sms: true, audience: { type: 'LATE_STUDENT', studentId: student.id } as Prisma.InputJsonValue,
            status: BatchStatus.QUEUED, totalRecipients: 1, smsRecipients: 1, smsParts: smsParts(body),
          },
        });
        await tx.messageRecipient.create({
          data: { batchId: batch.id, recipientType: RecipientType.STUDENT, studentId: student.id, dormitoryId, name: studentName, phone, renderedBody: body, smsStatus: SmsStatus.PENDING },
        });
        return { status: 'STUDENT_SENT' as GuardianSms, pending };
      }

      // If several records were imported/registered concurrently, recover the stage-two
      // student notification for this cycle before closing it with the guardian message.
      let studentQueuedInCycle = false;
      const secondRecordInCycle = waiting[1];
      const studentPhone = student.smsOptOut ? null : normalizeMobile(student.phone);
      if (secondRecordInCycle && !secondRecordInCycle.studentNotifiedAt && studentPhone) {
        const studentTpl = await tx.messageTemplate.findFirst({ where: { universityId: student.universityId, key: 'LATE_STUDENT' }, select: { body: true } });
        const studentBody = render(studentTpl?.body ?? STUDENT_SMS, { ...vars, count: '2' });
        const studentMarked = await tx.lateArrival.updateMany({
          where: { id: secondRecordInCycle.id, studentNotifiedAt: null, guardianNotifiedAt: null },
          data: { studentNotifiedAt: new Date() },
        });
        if (studentMarked.count) {
          const studentBatch = await tx.messageBatch.create({
            data: {
              universityId: student.universityId, senderId: actor.id, senderName, senderRole: actor.role,
              body: studentBody, inApp: false, sms: true, audience: { type: 'LATE_STUDENT', studentId: student.id } as Prisma.InputJsonValue,
              status: BatchStatus.QUEUED, totalRecipients: 1, smsRecipients: 1, smsParts: smsParts(studentBody),
            },
          });
          await tx.messageRecipient.create({
            data: { batchId: studentBatch.id, recipientType: RecipientType.STUDENT, studentId: student.id, dormitoryId, name: studentName, phone: studentPhone, renderedBody: studentBody, smsStatus: SmsStatus.PENDING },
          });
          studentQueuedInCycle = true;
        }
      }

      // Stage 3: guardian message closes exactly this three-record cycle.
      const guardianPhone = normalizeMobile(student.guardianPhone);
      if (!guardianPhone) return { status: 'NO_GUARDIAN_PHONE' as GuardianSms, pending };
      // Close exactly the first three records. Any fourth/fifth record that was saved
      // concurrently belongs to the next cycle and remains pending.
      const cycleRows = waiting.slice(0, 3);
      const ids = cycleRows.map((w) => w.id);
      const claimed = await tx.lateArrival.updateMany({
        where: { id: { in: ids }, guardianNotifiedAt: null },
        data: { guardianNotifiedAt: new Date() },
      });
      if (claimed.count !== ids.length) throw new ConflictException('ALREADY_SENT');
      const tpl = await tx.messageTemplate.findFirst({ where: { universityId: student.universityId, key: 'LATE_GUARDIAN' }, select: { body: true } });
      const body = render(tpl?.body ?? GUARDIAN_SMS, { ...vars, count: '3' });
      const batch = await tx.messageBatch.create({
        data: {
          universityId: student.universityId, senderId: actor.id, senderName, senderRole: actor.role,
          body, inApp: false, sms: true, audience: { type: 'LATE_GUARDIAN', studentId: student.id } as Prisma.InputJsonValue,
          status: BatchStatus.QUEUED, totalRecipients: 1, smsRecipients: 1, smsParts: smsParts(body),
        },
      });
      await tx.messageRecipient.create({
        data: { batchId: batch.id, recipientType: RecipientType.STUDENT, studentId: student.id, dormitoryId, name: `اولیای ${studentName}`, phone: guardianPhone, renderedBody: body, smsStatus: SmsStatus.PENDING },
      });
      return { status: 'SENT' as GuardianSms, pending: pending - 3, studentQueuedInCycle };
    }).then(async (result) => {
      if (result.status === 'STUDENT_SENT') {
        await this.audit.log({ actor, action: 'late.student_sms', entity: 'Student', entityId: student.id, universityId: student.universityId, meta: { count: result.pending, dormitoryId } });
      } else if (result.status === 'SENT') {
        if (result.studentQueuedInCycle) await this.audit.log({ actor, action: 'late.student_sms', entity: 'Student', entityId: student.id, universityId: student.universityId, meta: { count: 2, dormitoryId } });
        await this.audit.log({ actor, action: 'late.guardian_sms', entity: 'Student', entityId: student.id, universityId: student.universityId, meta: { count: 3, dormitoryId } });
      }
      return result;
    }).catch((e) => {
      if (e instanceof ConflictException) return { status: 'ALREADY_SENT' as GuardianSms, pending: 0 };
      throw e;
    });
  }

  async list(actor: AuthUser, q: ListLateArrivalsDto) {
    const where: Prisma.LateArrivalWhereInput = {
      ...(q.studentId ? { studentId: q.studentId } : {}), ...(q.kind ? { kind: q.kind } : {}),
      ...(q.from || q.to ? { date: { ...(q.from ? { gte: dateOnly(q.from) } : {}), ...(q.to ? { lte: dateOnly(q.to) } : {}) } } : {}),
    };
    if (actor.role === Role.DORM_SUPERVISOR || actor.role === Role.ATTENDANT) where.dormitoryId = requireDormitory(actor);
    else { where.universityId = requireUniversity(actor); if (q.dormitoryId) where.dormitoryId = q.dormitoryId; }

    const [rows, total] = await Promise.all([
      this.prisma.lateArrival.findMany({
        where, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], skip: (q.page - 1) * q.limit, take: q.limit,
        include: { student: { select: { firstName: true, lastName: true, studentNumber: true } } },
      }),
      this.prisma.lateArrival.count({ where }),
    ]);
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedById))] } }, select: { id: true, firstName: true, lastName: true } });
    const byId = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
    const dorms = await this.prisma.dormitory.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.dormitoryId))] } }, select: { id: true, name: true } });
    const dormName = new Map(dorms.map((d) => [d.id, d.name]));
    return {
      total, page: q.page, limit: q.limit, threshold: this.threshold,
      items: rows.map((r) => ({
        id: r.id, studentId: r.studentId, studentName: `${r.student.firstName} ${r.student.lastName}`.trim(), studentNumber: r.student.studentNumber,
        dormitoryId: r.dormitoryId, dormitoryName: dormName.get(r.dormitoryId) ?? null,
        date: dateStr(r.date), arrivedAt: r.arrivedAt, kind: r.kind, reason: r.reason, recordedBy: byId.get(r.recordedById) ?? null,
        guardianNotified: !!r.guardianNotifiedAt, studentNotified: !!r.studentNotifiedAt, createdAt: r.createdAt,
      })),
    };
  }

  /** A mistaken record may be deleted until the guardian SMS has counted it; an attendant only his own, within 12 hours. */
  async remove(actor: AuthUser, id: string) {
    const rec = await this.prisma.lateArrival.findUnique({ where: { id } });
    if (!rec || !inScope(actor, { universityId: rec.universityId, dormitoryId: rec.dormitoryId })) throw new NotFoundException('Record not found');
    if (rec.guardianNotifiedAt || rec.studentNotifiedAt) throw new ConflictException('برای این تأخیر پیامک ثبت شده و قابل حذف نیست');
    if (actor.role === Role.ATTENDANT && (rec.recordedById !== actor.id || Date.now() - rec.createdAt.getTime() > 12 * 3_600_000)) {
      throw new ForbiddenException('متصدی فقط موارد ثبت‌شده‌ی خودش را تا ۱۲ ساعت بعد می‌تواند حذف کند');
    }
    await this.prisma.lateArrival.delete({ where: { id } });
    await this.audit.log({ actor, action: 'late.delete', entity: 'LateArrival', entityId: id, universityId: rec.universityId, meta: { studentId: rec.studentId, kind: rec.kind } });
    return { ok: true };
  }
}
