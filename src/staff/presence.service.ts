import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { OvertimeApprovalStatus, Prisma, Role, ShiftIncidentType } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { AuditService } from '../audit/audit.service';
import { dateStr, todayTehran, weekdayOf } from '../common/dates';
import { requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { checkGeofence } from '../common/geo';
import { CheckInDto, ClosePresenceDto, GeoDto, ListPresenceDto, ManualPresenceDto, CorrectPresenceDto } from './dto/staff.dto';

const EARLY_MS = 30 * 60_000; // check-in is accepted up to 30 minutes before the shift starts

@Injectable()
export class PresenceService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** اعلام حضور و تحویل شیفت */
  async checkIn(actor: AuthUser, dto: CheckInDto) {
    const universityId = requireUniversity(actor);
    if (actor.role === Role.PSYCHOLOGIST && !dto.dormitoryId) throw new BadRequestException('Choose the dormitory you are visiting');
    const dormitoryId = dto.dormitoryId ?? requireDormitory(actor);
    if (await this.prisma.staffPresence.findFirst({ where: { userId: actor.id, checkOutAt: null } })) {
      throw new ConflictException('You are already checked in');
    }
    if (!dormitoryId) throw new BadRequestException('خوابگاه را انتخاب کنید');
    const dorm = await this.prisma.dormitory.findFirst({ where: { id: dormitoryId, universityId } });
    if (!dorm) throw new NotFoundException('Dormitory not found');

    this.assertQrAndGeo(dorm, dto.qrToken);
    const geo = checkGeofence(dorm, dto.location); // QR + GPS must both be valid
    const now = new Date(); // trusted server time; QR attendance must not be backdated by the device
    let shiftId: string | null = null;
    let unscheduled = false;
    let scheduleId: string | null = null;
    if (actor.role === Role.PSYCHOLOGIST) {
      // a psychologist announces his presence in a dormitory according to the plan set by the counseling office
      scheduleId = await this.matchVisit(actor.id, dormitoryId, now);
      unscheduled = !scheduleId; // allowed, but flagged for the counseling office
    } else if (actor.role === Role.ATTENDANT) {
      const shift = await this.prisma.shift.findFirst({
        where: {
          userId: actor.id, dormitoryId, cancelledAt: null,
          startsAt: { lte: new Date(now.getTime() + EARLY_MS) }, endsAt: { gte: now },
        },
        orderBy: { startsAt: 'asc' },
      });
      if (shift) {
        shiftId = shift.id;
        const rules = await this.prisma.shiftSettings.findUnique({ where: { universityId } });
        const grace = rules?.graceMinutes ?? 15;
        const actualLateMinutes = Math.max(0, Math.floor((now.getTime() - shift.startsAt.getTime()) / 60000));
        const deductibleMinutes = Math.max(0, actualLateMinutes - grace);
        if (actualLateMinutes > 0) await this.prisma.shiftIncident.create({ data: { universityId, dormitoryId, userId: actor.id, shiftId: shift.id, type: ShiftIncidentType.LATE_ARRIVAL, occurredAt: now, minutes: actualLateMinutes, deductibleMinutes, note: deductibleMinutes ? `تأخیر؛ ${grace} دقیقه مهلت ارفاقی کسر شده است` : `تأخیر در محدوده ${grace} دقیقه مهلت ارفاقی` } });
      } else if (dormitoryId !== actor.dormitoryId) throw new ForbiddenException('You have no shift in that dormitory right now');
      else unscheduled = true; // allowed, but flagged for the supervisor
    } else if (dormitoryId !== actor.dormitoryId) {
      throw new ForbiddenException('You can only check in at your own dormitory');
    }
    let handoverFromUserId = dto.handoverFromUserId;
    if (!handoverFromUserId && actor.role === Role.ATTENDANT && shiftId) {
      const outgoing = await this.prisma.staffPresence.findFirst({ where: { dormitoryId, userId: { not: actor.id }, checkOutAt: null }, orderBy: { checkInAt: 'asc' } });
      if (outgoing) handoverFromUserId = outgoing.userId;
    }
    if (dto.handoverFromUserId) {
      const prev = await this.prisma.user.findFirst({ where: { id: dto.handoverFromUserId, universityId, role: Role.ATTENDANT } });
      if (!prev) throw new BadRequestException('handoverFromUserId is not an attendant of your university');
    }
    const presence = await this.prisma.staffPresence.create({
      data: {
        universityId, userId: actor.id, dormitoryId, shiftId, scheduleId, unscheduled, checkInAt: now, checkInRecordedAt: new Date(),
        checkInDistanceM: geo?.distanceM, checkInAccuracyM: geo?.accuracyM,
        handoverFromUserId, handoverNote: dto.handoverNote,
      },
    });
    await this.audit.log({ actor, action: 'presence.qr_check_in', entity: 'StaffPresence', entityId: presence.id, universityId, meta: { dormitoryId, qrVersion: dorm.attendanceQrVersion, distanceM: geo?.distanceM ?? null, accuracyM: geo?.accuracyM ?? null } });
    return presence;
  }

  private assertQrAndGeo(dorm: { id: string; name: string; latitude: number | null; longitude: number | null; geofenceRadiusM: number; attendanceQrVersion: number; attendanceQrEnabled: boolean }, token: string) {
    if (!dorm.attendanceQrEnabled || dorm.attendanceQrVersion < 1) throw new ForbiddenException('کد QR این خوابگاه هنوز توسط مدیر سیستم فعال نشده است.');
    if (dorm.latitude == null || dorm.longitude == null || dorm.geofenceRadiusM <= 0) throw new BadRequestException('برای ثبت حضور با QR، ابتدا مختصات خوابگاه و شعاع مجاز موقعیت‌یابی را در تنظیمات خوابگاه ثبت کنید.');
    const parts = typeof token === 'string' ? token.split('|') : [];
    if (parts.length !== 4 || parts[0] !== 'MAD1' || parts[1] !== dorm.id || Number(parts[2]) !== dorm.attendanceQrVersion || !this.verifyQrSignature(dorm.id, dorm.attendanceQrVersion, parts[3])) {
      throw new ForbiddenException('کد QR نامعتبر یا منقضی است؛ کد نصب‌شده در خوابگاه را بررسی کنید.');
    }
  }

  private verifyQrSignature(dormitoryId: string, version: number, signature: string): boolean {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 32) return false;
    const expected = createHmac('sha256', secret).update(`${dormitoryId}:${version}`).digest('base64url');
    const a = Buffer.from(signature); const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Finds the active weekly plan of this psychologist for this dormitory that covers `now` (30 min early .. 60 min late). */
  private async matchVisit(userId: string, dormitoryId: string, now: Date): Promise<string | null> {
    const day = todayTehran(now);
    const plans = await this.prisma.psychSchedule.findMany({ where: { psychologistId: userId, dormitoryId, isActive: true, weekdays: { has: weekdayOf(day) } } });
    for (const p of plans) {
      if ((p.validFrom && day < dateStr(p.validFrom)) || (p.validTo && day > dateStr(p.validTo))) continue;
      const start = new Date(`${day}T${p.startTime}:00+03:30`);
      const end = new Date(`${day}T${p.endTime}:00+03:30`);
      if (now.getTime() >= start.getTime() - EARLY_MS && now.getTime() <= end.getTime() + 60 * 60_000) return p.id;
    }
    return null;
  }

  async checkOut(actor: AuthUser, qrToken: string, clientTime?: string, note?: string, location?: GeoDto) {
    const open = await this.prisma.staffPresence.findFirst({ where: { userId: actor.id, checkOutAt: null } });
    if (!open) throw new ConflictException('You are not checked in');
    const dorm = await this.prisma.dormitory.findUnique({ where: { id: open.dormitoryId } });
    if (!dorm) throw new NotFoundException('Dormitory not found');
    this.assertQrAndGeo(dorm, qrToken);
    const geo = checkGeofence(dorm, location);
    const actualOut = new Date();
    const updated = await this.prisma.staffPresence.update({
      where: { id: open.id },
      data: { checkOutAt: actualOut, checkOutRecordedAt: new Date(), checkOutNote: note, checkOutDistanceM: geo?.distanceM, checkOutAccuracyM: geo?.accuracyM },
      include: { shift: true },
    });
    await this.audit.log({ actor, action: 'presence.qr_check_out', entity: 'StaffPresence', entityId: open.id, universityId: open.universityId, meta: { dormitoryId: open.dormitoryId, qrVersion: dorm.attendanceQrVersion, distanceM: geo?.distanceM ?? null, accuracyM: geo?.accuracyM ?? null } });
    if (updated.shift) {
      const shift = updated.shift;
      const requiredEnd = new Date(shift.endsAt.getTime() - shift.overtimeMinutes * 60000);
      const earlyMinutes = Math.max(0, Math.floor((requiredEnd.getTime() - actualOut.getTime()) / 60000));
      if (earlyMinutes > 0) await this.prisma.shiftIncident.create({ data: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: actor.id, shiftId: shift.id, presenceId: open.id, type: ShiftIncidentType.EARLY_DEPARTURE, occurredAt: actualOut, minutes: earlyMinutes, deductibleMinutes: earlyMinutes, note: 'خروج پیش از پایان زمان برنامه‌ریزی‌شده؛ نیازمند بررسی سرپرست' } });
      if (shift.overtimeMinutes > 0 || actualOut > shift.endsAt) {
        const overtimeStart = new Date(shift.endsAt.getTime() - shift.overtimeMinutes * 60000);
        const plannedExtension = Math.max(0, Math.min(shift.overtimeMinutes, Math.floor((actualOut.getTime() - overtimeStart.getTime()) / 60000)));
        const beyondScheduled = Math.max(0, Math.floor((actualOut.getTime() - shift.endsAt.getTime()) / 60000));
        const overtimeMinutes = plannedExtension + beyondScheduled;
        if (overtimeMinutes > 0) await this.prisma.overtimeApproval.upsert({
          where: { presenceId: open.id },
          create: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: actor.id, shiftId: shift.id, presenceId: open.id, minutes: overtimeMinutes, status: OvertimeApprovalStatus.PENDING },
          update: { minutes: overtimeMinutes, status: OvertimeApprovalStatus.PENDING, decidedAt: null, decidedById: null, decisionNote: null },
        });
      }
      // A next shift that is due now but has not checked in means the handover was missed.
      const nextShift = await this.prisma.shift.findFirst({ where: { dormitoryId: open.dormitoryId, id: { not: shift.id }, userId: { not: actor.id }, cancelledAt: null, startsAt: { gte: shift.startsAt, lte: shift.endsAt } }, orderBy: { startsAt: 'desc' } });
      if (nextShift) {
        await this.prisma.overtimeApproval.updateMany({ where: { presenceId: open.id }, data: { linkedShiftId: nextShift.id } });
        const nextPresence = await this.prisma.staffPresence.findFirst({ where: { shiftId: nextShift.id, checkInAt: { lte: actualOut } } });
        if (!nextPresence) await this.prisma.shiftIncident.create({ data: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: actor.id, shiftId: shift.id, presenceId: open.id, type: ShiftIncidentType.LEFT_WITHOUT_HANDOVER, occurredAt: actualOut, note: 'خروج بدون ثبت حضور نیروی تحویل‌گیرنده' } });
      }
    }
    return updated;
  }

  /**
   * Supervisor (own dormitory) or system manager closes a presence the employee forgot to end
   * (the employee cannot check out from outside the dormitory radius).
   */
  async closeOpen(actor: AuthUser, id: string, dto: ClosePresenceDto) {
    const open = await this.prisma.staffPresence.findFirst({ where: { id, universityId: requireUniversity(actor), checkOutAt: null } });
    if (!open) throw new NotFoundException('No open presence found');
    if (actor.role === Role.DORM_SUPERVISOR && open.dormitoryId !== requireDormitory(actor)) throw new NotFoundException('No open presence found');
    if (open.userId === actor.id) throw new ForbiddenException('You cannot close your own presence');
    const now = new Date();
    const at = dto.at ? new Date(dto.at) : now;
    if (at < open.checkInAt || at.getTime() > now.getTime() + 5 * 60_000) throw new BadRequestException('زمان خروج باید بعد از ساعت حضور و نه در آینده باشد');
    const updated = await this.prisma.staffPresence.update({
      where: { id },
      data: { checkOutAt: at, checkOutRecordedAt: now, closedById: actor.id, checkOutNote: `بسته‌شده توسط ${actor.role === Role.SYSTEM_MANAGER ? 'مدیر سیستم' : 'سرپرست'}: ${dto.note.trim()}` },
      include: { shift: true },
    });
    if (updated.shift) {
      const shift = updated.shift;
      const requiredEnd = new Date(shift.endsAt.getTime() - shift.overtimeMinutes * 60000);
      const earlyMinutes = Math.max(0, Math.floor((requiredEnd.getTime() - at.getTime()) / 60000));
      if (earlyMinutes > 0) await this.prisma.shiftIncident.create({ data: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: open.userId, shiftId: shift.id, presenceId: open.id, type: ShiftIncidentType.EARLY_DEPARTURE, occurredAt: at, minutes: earlyMinutes, deductibleMinutes: earlyMinutes, note: `خروج توسط سرپرست/مدیر ثبت شد: ${dto.note.trim()}` } });
      if (shift.overtimeMinutes > 0 || at > shift.endsAt) {
        const overtimeStart = new Date(shift.endsAt.getTime() - shift.overtimeMinutes * 60000);
        const planned = Math.max(0, Math.min(shift.overtimeMinutes, Math.floor((at.getTime() - overtimeStart.getTime()) / 60000)));
        const extra = Math.max(0, Math.floor((at.getTime() - shift.endsAt.getTime()) / 60000));
        const minutes = planned + extra;
        if (minutes > 0) await this.prisma.overtimeApproval.upsert({ where: { presenceId: open.id }, create: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: open.userId, shiftId: shift.id, presenceId: open.id, minutes, status: OvertimeApprovalStatus.PENDING }, update: { minutes, status: OvertimeApprovalStatus.PENDING, decidedAt: null, decidedById: null, decisionNote: null } });
      }
      const nextShift = await this.prisma.shift.findFirst({ where: { dormitoryId: open.dormitoryId, id: { not: shift.id }, userId: { not: open.userId }, cancelledAt: null, startsAt: { gte: shift.startsAt, lte: shift.endsAt } }, orderBy: { startsAt: 'asc' } });
      if (nextShift) {
        await this.prisma.overtimeApproval.updateMany({ where: { presenceId: open.id }, data: { linkedShiftId: nextShift.id } });
        const nextPresence = await this.prisma.staffPresence.findFirst({ where: { shiftId: nextShift.id, checkInAt: { lte: at } } });
        if (!nextPresence) await this.prisma.shiftIncident.create({ data: { universityId: open.universityId, dormitoryId: open.dormitoryId, userId: open.userId, shiftId: shift.id, presenceId: open.id, type: ShiftIncidentType.LEFT_WITHOUT_HANDOVER, occurredAt: at, note: `خروج توسط سرپرست/مدیر ثبت شد؛ تحویل‌گیرنده هنوز حضور ثبت نکرده است: ${dto.note.trim()}` } });
      }
    }
    await this.audit.log({ actor, action: 'presence.close', entity: 'StaffPresence', entityId: id, universityId: open.universityId, meta: { checkInAt: open.checkInAt.toISOString(), checkOutAt: at.toISOString(), note: dto.note } });
    return updated;
  }

  /** Manual fallback for a failed device/app; original actor and reason remain auditable. */
  async manualRecord(actor: AuthUser, dto: ManualPresenceDto) {
    const universityId = requireUniversity(actor);
    const dormitoryId = actor.role === Role.DORM_SUPERVISOR ? requireDormitory(actor) : dto.dormitoryId;
    if (!dormitoryId) throw new BadRequestException('خوابگاه را انتخاب کنید');
    const dorm = await this.prisma.dormitory.findFirst({ where: { id: dormitoryId, universityId } });
    if (!dorm) throw new NotFoundException('خوابگاه پیدا نشد');
    const user = await this.prisma.user.findFirst({ where: { id: dto.userId, universityId, role: { in: [Role.ATTENDANT, Role.SERVICE_STAFF] }, isActive: true } });
    if (!user || (actor.role === Role.DORM_SUPERVISOR && user.dormitoryId !== dormitoryId)) throw new NotFoundException('کارمند پیدا نشد');
    const checkInAt = new Date(dto.checkInAt), checkOutAt = new Date(dto.checkOutAt);
    if (!(checkOutAt > checkInAt) || checkOutAt > new Date()) throw new BadRequestException('بازه حضور معتبر نیست');
    const overlap = await this.prisma.staffPresence.findFirst({ where: { userId: user.id, checkInAt: { lt: checkOutAt }, OR: [{ checkOutAt: null }, { checkOutAt: { gt: checkInAt } }] } });
    if (overlap) throw new ConflictException('برای این کارمند در این بازه حضور دیگری ثبت شده است');
    const shift = await this.prisma.shift.findFirst({ where: { userId: user.id, dormitoryId, cancelledAt: null, startsAt: { lt: checkOutAt }, endsAt: { gt: checkInAt } }, orderBy: { startsAt: 'asc' } });
    const record = await this.prisma.staffPresence.create({ data: { universityId, userId: user.id, dormitoryId, shiftId: shift?.id ?? null, unscheduled: !shift, checkInAt, checkOutAt, checkInRecordedAt: new Date(), checkOutRecordedAt: new Date(), closedById: actor.id, checkOutNote: `ثبت دستی توسط مدیر/سرپرست: ${dto.reason.trim()}` } });
    if (shift) await this.prisma.shiftIncident.updateMany({ where: { shiftId: shift.id, type: ShiftIncidentType.ABSENCE, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: actor.id, deductionWaived: true, resolutionNote: 'حضور به‌صورت دستی ثبت شد؛ ' + dto.reason.trim() } });
    await this.audit.log({ actor, action: 'presence.manual_record', entity: 'StaffPresence', entityId: record.id, universityId, meta: { userId: user.id, dormitoryId, checkInAt: checkInAt.toISOString(), checkOutAt: checkOutAt.toISOString(), reason: dto.reason } });
    return record;
  }

  /** Correct a presence record without losing the original values. */
  async correct(actor: AuthUser, id: string, dto: CorrectPresenceDto) {
    const old = await this.prisma.staffPresence.findFirst({ where: { id, universityId: requireUniversity(actor) } });
    if (!old || (actor.role === Role.DORM_SUPERVISOR && old.dormitoryId !== requireDormitory(actor))) throw new NotFoundException('سابقه حضور پیدا نشد');
    const checkInAt = dto.checkInAt ? new Date(dto.checkInAt) : old.checkInAt;
    const checkOutAt = dto.checkOutAt === null ? null : dto.checkOutAt ? new Date(dto.checkOutAt) : old.checkOutAt;
    if (checkOutAt && checkOutAt <= checkInAt) throw new BadRequestException('ساعت خروج باید بعد از ورود باشد');
    if (checkInAt > new Date() || (checkOutAt && checkOutAt > new Date())) throw new BadRequestException('زمان حضور نمی‌تواند در آینده باشد');
    const updated = await this.prisma.staffPresence.update({ where: { id }, data: { checkInAt, checkOutAt, checkOutRecordedAt: new Date(), closedById: actor.id, checkOutNote: `${old.checkOutNote || ''} | اصلاح دستی: ${dto.reason.trim()}`.slice(0, 1000) } });
    if (old.shiftId) await this.prisma.shiftIncident.updateMany({ where: { shiftId: old.shiftId, type: ShiftIncidentType.ABSENCE, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: actor.id, deductionWaived: true, resolutionNote: 'سابقه حضور اصلاح شد؛ ' + dto.reason.trim() } });
    await this.audit.log({ actor, action: 'presence.correct', entity: 'StaffPresence', entityId: id, universityId: old.universityId, meta: { before: { checkInAt: old.checkInAt.toISOString(), checkOutAt: old.checkOutAt?.toISOString() ?? null }, after: { checkInAt: checkInAt.toISOString(), checkOutAt: checkOutAt?.toISOString() ?? null }, reason: dto.reason } });
    return updated;
  }

  current(actor: AuthUser) {
    return this.prisma.staffPresence.findFirst({ where: { userId: actor.id, checkOutAt: null } });
  }

  /** Supervisors see their dormitory, managers the whole university (جریان حضور همکاران). */
  async list(actor: AuthUser, q: ListPresenceDto) {
    const where: Prisma.StaffPresenceWhereInput = {
      ...(q.dormitoryId ? { dormitoryId: q.dormitoryId } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.openOnly ? { checkOutAt: null } : {}),
      ...(q.from || q.to ? { checkInAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    if (actor.role === Role.ATTENDANT || actor.role === Role.SERVICE_STAFF || actor.role === Role.PSYCHOLOGIST) where.userId = actor.id;
    else if (actor.role === Role.COUNSELING) { where.universityId = requireUniversity(actor); where.user = { role: Role.PSYCHOLOGIST }; }
    else if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    else where.universityId = requireUniversity(actor);

    const [items, total] = await Promise.all([
      this.prisma.staffPresence.findMany({
        where, orderBy: { checkInAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
        include: { user: { select: { id: true, firstName: true, lastName: true, role: true } } },
      }),
      this.prisma.staffPresence.count({ where }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  }
}
