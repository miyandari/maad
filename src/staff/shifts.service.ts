import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LeaveStatus, Prisma, Role, ShiftType } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { addDays, dateOnly, dateStr, daysBetween, tehranAt, todayTehran, weekdayOf } from '../common/dates';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateHolidaysDto, CreateShiftDto, GenerateShiftsDto, ListHolidaysDto, ListShiftsDto, ReplaceShiftDto, ShiftSettingsDto, UpdateShiftDto, ResetShiftRangeDto } from './dto/staff.dto';

const DEFAULTS = { startHour: 14, workdayEndHour: 8, holidayEndHour: 14, weeklyOffDays: [5], graceMinutes: 15 };
type Rules = typeof DEFAULTS;

/**
 * Shift rules: an attendant works 14:00 -> 08:00 next day and hands over to the supervisor. When the next morning is
 * a holiday (weekly off day or listed holiday) he stays until 14:00 and hands over to the next attendant; those
 * extra hours (08:00-14:00 = 6 h) are overtime.
 */
@Injectable()
export class ShiftsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  // ---------------- rules & holidays ----------------

  private async rulesFor(universityId: string): Promise<Rules> {
    const s = await this.prisma.shiftSettings.findUnique({ where: { universityId } });
    return s ? { startHour: s.startHour, workdayEndHour: s.workdayEndHour, holidayEndHour: s.holidayEndHour, weeklyOffDays: s.weeklyOffDays, graceMinutes: s.graceMinutes ?? 15 } : DEFAULTS;
  }

  getSettings(actor: AuthUser) {
    return this.rulesFor(requireUniversity(actor));
  }

  async saveSettings(actor: AuthUser, dto: ShiftSettingsDto) {
    const universityId = requireUniversity(actor);
    if (dto.holidayEndHour < dto.workdayEndHour) throw new BadRequestException('holidayEndHour must not be earlier than workdayEndHour');
    const data = { ...dto, graceMinutes: dto.graceMinutes ?? 15, weeklyOffDays: [...new Set(dto.weeklyOffDays)] };
    const s = await this.prisma.shiftSettings.upsert({ where: { universityId }, create: { universityId, ...data }, update: data });
    await this.audit.log({ actor, action: 'shift.settings', entity: 'ShiftSettings', entityId: universityId, universityId, meta: { ...data } });
    return s;
  }

  async listHolidays(actor: AuthUser, q: ListHolidaysDto) {
    const from = q.from ?? addDays(todayTehran(), -30);
    return this.prisma.holiday.findMany({
      where: { universityId: requireUniversity(actor), date: { gte: dateOnly(from), ...(q.to ? { lte: dateOnly(q.to) } : {}) } },
      orderBy: { date: 'asc' }, take: 500,
    });
  }

  async addHolidays(actor: AuthUser, dto: CreateHolidaysDto) {
    const universityId = requireUniversity(actor);
    const res = await this.prisma.holiday.createMany({
      data: dto.items.map((i) => ({ universityId, date: dateOnly(i.date), title: i.title.trim() })), skipDuplicates: true,
    });
    await this.audit.log({ actor, action: 'shift.holidays_add', entity: 'Holiday', universityId, meta: { requested: dto.items.length, added: res.count } });
    return { added: res.count, ignoredDuplicates: dto.items.length - res.count };
  }

  async deleteHoliday(actor: AuthUser, id: string) {
    const res = await this.prisma.holiday.deleteMany({ where: { id, universityId: requireUniversity(actor) } });
    if (res.count === 0) throw new NotFoundException('Holiday not found');
    return { ok: true };
  }

  private async holidaySet(universityId: string, from: string, to: string) {
    const rows = await this.prisma.holiday.findMany({ where: { universityId, date: { gte: dateOnly(from), lte: dateOnly(to) } }, select: { date: true } });
    return new Set<string>(rows.map((r) => dateStr(r.date)));
  }

  private isOff(day: string, rules: Rules, holidays: Set<string>) {
    return rules.weeklyOffDays.includes(weekdayOf(day)) || holidays.has(day);
  }

  /** Start/end/overtime of the standard shift that STARTS on `day`. */
  private standard(day: string, rules: Rules, holidays: Set<string>) {
    const next = addDays(day, 1);
    const off = this.isOff(next, rules, holidays);
    return {
      startsAt: tehranAt(day, rules.startHour),
      endsAt: tehranAt(next, off ? rules.holidayEndHour : rules.workdayEndHour),
      overtimeMinutes: off ? Math.max(0, (rules.holidayEndHour - rules.workdayEndHour) * 60) : 0,
    };
  }

  // ---------------- shifts ----------------

  private async dormitory(actor: AuthUser, id: string) {
    const dorm = await this.prisma.dormitory.findUnique({ where: { id } });
    if (!dorm || !inScope(actor, { universityId: dorm.universityId, dormitoryId: dorm.id })) throw new NotFoundException('Dormitory not found');
    return dorm;
  }

  private async assertConcurrentPolicy(dormitoryId: string, from: Date, to: Date, excludeId?: string) {
    const dorm = await this.prisma.dormitory.findUnique({ where: { id: dormitoryId }, select: { allowConcurrentAttendants: true } });
    if (dorm?.allowConcurrentAttendants) return;
    const overlap = await this.prisma.shift.findFirst({
      where: { dormitoryId, cancelledAt: null, ...(excludeId ? { id: { not: excludeId } } : {}), startsAt: { lt: to }, endsAt: { gt: from } },
      select: { id: true },
    });
    if (overlap) throw new ConflictException('این خوابگاه برای شیفت هم‌زمان دو متصدی تنظیم نشده است؛ ابتدا تنظیم خوابگاه را فعال کنید');
  }

  private async conflicts(userIds: string[], from: Date, to: Date) {
    const [shifts, leaves] = await Promise.all([
      this.prisma.shift.findMany({ where: { userId: { in: userIds }, cancelledAt: null, startsAt: { lt: to }, endsAt: { gt: from } }, select: { userId: true, startsAt: true, endsAt: true } }),
      this.prisma.leaveRequest.findMany({ where: { requesterId: { in: userIds }, status: LeaveStatus.APPROVED, startsAt: { lt: to }, endsAt: { gt: from } }, select: { requesterId: true, startsAt: true, endsAt: true } }),
    ]);
    return { shifts, leaves };
  }

  /**
   * Who may hold a shift: an active attendant (student workers are attendants) of the dormitory's university.
   * A supervisor may schedule only his own attendants — and himself, to stay on as the attendant of his dormitory.
   */
  private async worker(actor: AuthUser, dorm: { id: string; universityId: string }, userId: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, universityId: dorm.universityId, isActive: true, role: { in: [Role.ATTENDANT, Role.DORM_SUPERVISOR] } } });
    if (!user) throw new NotFoundException('Attendant not found');
    if (user.role === Role.DORM_SUPERVISOR) {
      if (actor.role !== Role.DORM_SUPERVISOR || user.id !== actor.id || dorm.id !== actor.dormitoryId) {
        throw new ForbiddenException('سرپرست فقط خودش را و فقط در شیفت خوابگاه خودش می‌تواند به‌جای متصدی بگذارد');
      }
    } else if (actor.role === Role.DORM_SUPERVISOR && user.dormitoryId !== actor.dormitoryId) {
      throw new ForbiddenException('You can only schedule your own attendants; ask the system manager for extra shifts');
    }
    return user;
  }

  /**
   * Supervisors schedule their own attendants. The system manager can schedule any attendant of the
   * university into any dormitory — that is how an "extra shift in another dormitory" (جابجایی) is done.
   */
  async create(actor: AuthUser, dto: CreateShiftDto) {
    const dorm = await this.dormitory(actor, dto.dormitoryId);
    const user = await this.worker(actor, dorm, dto.userId);

    let start: Date, end: Date, overtimeMinutes = 0;
    if (dto.date) {
      const rules = await this.rulesFor(dorm.universityId);
      ({ startsAt: start, endsAt: end, overtimeMinutes } = this.standard(dto.date, rules, await this.holidaySet(dorm.universityId, dto.date, addDays(dto.date, 1))));
    } else {
      if (!dto.startsAt || !dto.endsAt) throw new BadRequestException('Provide date (standard shift) or both startsAt and endsAt');
      start = new Date(dto.startsAt);
      end = new Date(dto.endsAt);
      if (!(end > start)) throw new BadRequestException('endsAt must be after startsAt');
      if (end.getTime() - start.getTime() > 30 * 3_600_000) throw new BadRequestException('A shift cannot exceed 30 hours');
    }
    const c = await this.conflicts([user.id], start, end);
    if (c.shifts.length) throw new ConflictException('The attendant already has a shift in this period');
    if (c.leaves.length) throw new ConflictException('The attendant is on approved leave in this period');
    await this.assertConcurrentPolicy(dorm.id, start, end);

    const shift = await this.prisma.shift.create({
      data: {
        dormitoryId: dorm.id, userId: user.id, startsAt: start, endsAt: end, overtimeMinutes, note: dto.note, createdById: actor.id,
        type: dto.type ?? (user.role === Role.DORM_SUPERVISOR ? ShiftType.COVER : user.dormitoryId === dorm.id ? ShiftType.REGULAR : ShiftType.EXTRA),
      },
    });
    await this.audit.log({ actor, action: 'shift.create', entity: 'Shift', entityId: shift.id, universityId: dorm.universityId, meta: { userId: user.id, dormitoryId: dorm.id, type: shift.type, overtimeMinutes } });
    return shift;
  }

  /** Rotation roster: day by day, one attendant, in the given order. Conflicts are reported, never overwritten. */
  async generate(actor: AuthUser, dto: GenerateShiftsDto) {
    const dorm = await this.dormitory(actor, dto.dormitoryId);
    const ids = dto.attendantIds;
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Duplicate attendant in the rotation');
    const days = daysBetween(dto.from, dto.to) + 1;
    if (days < 1) throw new BadRequestException('"to" must not be before "from"');
    if (days > 93) throw new BadRequestException('At most 93 days per roster');

    const users = await this.prisma.user.findMany({ where: { id: { in: ids }, universityId: dorm.universityId, role: Role.ATTENDANT, isActive: true } });
    if (users.length !== ids.length) throw new NotFoundException('Some attendants were not found');
    if (actor.role === Role.DORM_SUPERVISOR && users.some((u) => u.dormitoryId !== actor.dormitoryId)) {
      throw new ForbiddenException('You can only schedule your own attendants');
    }
    const byId = new Map(users.map((u) => [u.id, u]));
    const rules = await this.rulesFor(dorm.universityId);
    const holidays = await this.holidaySet(dorm.universityId, dto.from, addDays(dto.to, 1));
    const rangeFrom = tehranAt(addDays(dto.from, -1), 0);
    const rangeTo = tehranAt(addDays(dto.to, 3), 0);
    const existing = await this.conflicts(ids, rangeFrom, rangeTo);
    const dormPolicy = await this.prisma.dormitory.findUnique({ where: { id: dorm.id }, select: { allowConcurrentAttendants: true } });
    const dormShifts = dormPolicy?.allowConcurrentAttendants ? [] : await this.prisma.shift.findMany({
      where: { dormitoryId: dorm.id, cancelledAt: null, startsAt: { lt: rangeTo }, endsAt: { gt: rangeFrom } },
      select: { startsAt: true, endsAt: true },
    });
    const overlaps = (a: { startsAt: Date; endsAt: Date }, b: { startsAt: Date; endsAt: Date }) => a.startsAt < b.endsAt && a.endsAt > b.startsAt;

    const first = dto.firstIndex ?? 0;
    const rows = Array.from({ length: days }, (_, i) => {
      const date = addDays(dto.from, i);
      const userId = ids[(first + i) % ids.length];
      const std = this.standard(date, rules, holidays);
      const u = byId.get(userId)!;
      const reason = existing.shifts.some((s) => s.userId === userId && overlaps(s, std)) ? 'SHIFT_OVERLAP'
        : dormShifts.some((s) => overlaps(s, std)) ? 'DORM_CONCURRENT_DISABLED'
        : existing.leaves.some((l) => l.requesterId === userId && overlaps({ startsAt: l.startsAt, endsAt: l.endsAt }, std)) ? 'ON_LEAVE' : null;
      return { date, userId, userName: `${u.firstName} ${u.lastName}`, ...std, skipped: reason };
    });
    const toCreate = rows.filter((r) => !r.skipped);
    if (!dto.dryRun && toCreate.length) {
      await this.prisma.shift.createMany({
        data: toCreate.map((r) => ({
          dormitoryId: dorm.id, userId: r.userId, startsAt: r.startsAt, endsAt: r.endsAt, overtimeMinutes: r.overtimeMinutes, createdById: actor.id,
          type: byId.get(r.userId)!.dormitoryId === dorm.id ? ShiftType.REGULAR : ShiftType.EXTRA,
        })),
      });
      await this.audit.log({
        actor, action: 'shift.generate', entity: 'Dormitory', entityId: dorm.id, universityId: dorm.universityId,
        meta: { from: dto.from, to: dto.to, attendants: ids.length, created: toCreate.length, skipped: rows.length - toCreate.length },
      });
    }
    return {
      dryRun: !!dto.dryRun, days, created: dto.dryRun ? 0 : toCreate.length, wouldCreate: toCreate.length,
      skipped: rows.filter((r) => r.skipped).map((r) => ({ date: r.date, userName: r.userName, reason: r.skipped })),
      overtimeHoursTotal: toCreate.reduce((s, r) => s + r.overtimeMinutes, 0) / 60,
      shifts: rows,
    };
  }

  async list(actor: AuthUser, q: ListShiftsDto) {
    const where: Prisma.ShiftWhereInput = {
      // Cancelled shifts stay out of ordinary planning/management views unless explicitly requested.
      ...(q.includeCancelled === true ? {} : { cancelledAt: null }),
      ...(q.dormitoryId ? { dormitoryId: q.dormitoryId } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.from || q.to ? { startsAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    if (actor.role === Role.ATTENDANT) where.userId = actor.id;
    else if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    else where.dormitory = { universityId: requireUniversity(actor) };

    const [items, total] = await Promise.all([
      this.prisma.shift.findMany({
        where, orderBy: { startsAt: 'asc' }, skip: (q.page - 1) * q.limit, take: q.limit,
        include: { user: { select: { id: true, firstName: true, lastName: true, isStudentWorker: true, workerPost: true } } },
      }),
      this.prisma.shift.count({ where }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  }

  /** Edit a future, not-yet-started shift. Existing attendance is never rewritten. */
  async update(actor: AuthUser, id: string, dto: UpdateShiftDto) {
    const shift = await this.prisma.shift.findUnique({ where: { id }, include: { dormitory: true } });
    if (!shift || !inScope(actor, { universityId: shift.dormitory.universityId, dormitoryId: shift.dormitoryId })) throw new NotFoundException('Shift not found');
    if (shift.cancelledAt) throw new ConflictException('شیفت لغوشده قابل ویرایش نیست');
    if (shift.startsAt <= new Date()) throw new ConflictException('ویرایش عادی فقط برای شیفت‌هایی است که هنوز شروع نشده‌اند');
    if (await this.prisma.staffPresence.count({ where: { shiftId: id } })) throw new ConflictException('برای این شیفت سابقه حضور ثبت شده است و امکان ویرایش عادی ندارد');
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : shift.startsAt;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : shift.endsAt;
    if (!(endsAt > startsAt)) throw new BadRequestException('زمان پایان باید بعد از زمان شروع باشد');
    if (endsAt.getTime() - startsAt.getTime() > 30 * 3_600_000) throw new BadRequestException('مدت شیفت نمی‌تواند بیشتر از ۳۰ ساعت باشد');
    const user = dto.userId ? await this.worker(actor, shift.dormitory, dto.userId) : null;
    const userId = user?.id ?? shift.userId;
    const conflicts = await this.prisma.shift.findMany({ where: { id: { not: id }, userId, cancelledAt: null, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } }, select: { id: true } });
    if (conflicts.length) throw new ConflictException('برای این متصدی در بازه انتخابی شیفت دیگری ثبت شده است');
    const leave = await this.prisma.leaveRequest.findFirst({ where: { requesterId: userId, status: LeaveStatus.APPROVED, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } }, select: { id: true } });
    if (leave) throw new ConflictException('متصدی در این بازه مرخصی تأییدشده دارد');
    const updated = await this.prisma.shift.update({ where: { id }, data: { userId, startsAt, endsAt, ...(dto.note !== undefined ? { note: dto.note } : {}) }, include: { user: { select: { id: true, firstName: true, lastName: true } } } });
    await this.audit.log({ actor, action: 'shift.update', entity: 'Shift', entityId: id, universityId: shift.dormitory.universityId, meta: { before: { userId: shift.userId, startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString(), note: shift.note }, after: { userId, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), note: updated.note } } });
    return updated;
  }

  /** Atomic range reset: if any selected shift has started or has attendance, nothing is changed. */
  async resetRange(actor: AuthUser, dto: ResetShiftRangeDto) {
    if (dto.to < dto.from) throw new BadRequestException('تاریخ پایان بازه قبل از تاریخ شروع است');
    const from = tehranAt(dto.from, 0);
    const to = tehranAt(addDays(dto.to, 1), 0);
    const where: Prisma.ShiftWhereInput = { cancelledAt: null, startsAt: { gte: from, lt: to } };
    if (dto.dormitoryId) {
      const dorm = await this.dormitory(actor, dto.dormitoryId);
      where.dormitoryId = dorm.id;
    } else if (actor.role === Role.DORM_SUPERVISOR) where.dormitoryId = requireDormitory(actor);
    else where.dormitory = { universityId: requireUniversity(actor) };
    const shifts = await this.prisma.shift.findMany({ where, select: { id: true, startsAt: true, userId: true, dormitoryId: true } });
    if (!shifts.length) return { ok: true, cancelled: 0, message: 'در بازه انتخابی شیفت فعالی پیدا نشد' };
    const now = new Date();
    const started = shifts.filter((x) => x.startsAt <= now);
    if (started.length) throw new ConflictException({ message: 'بازنشانی انجام نشد؛ حداقل یک شیفت در این بازه شروع شده است. هیچ شیفتی تغییر نکرد.', startedShiftCount: started.length, earliestStartedAt: started.sort((a,b) => a.startsAt.getTime()-b.startsAt.getTime())[0].startsAt });
    const ids = shifts.map((x) => x.id);
    const attendanceCount = await this.prisma.staffPresence.count({ where: { shiftId: { in: ids } } });
    if (attendanceCount) throw new ConflictException('بازنشانی انجام نشد؛ برای یکی از شیفت‌ها سابقه حضور ثبت شده است. هیچ شیفتی تغییر نکرد.');
    const result = await this.prisma.$transaction(async (tx) => tx.shift.updateMany({ where: { id: { in: ids }, cancelledAt: null, startsAt: { gt: now } }, data: { cancelledAt: now } }));
    if (result.count !== ids.length) throw new ConflictException('وضعیت شیفت‌ها در حین عملیات تغییر کرده است؛ بازنشانی انجام نشد. دوباره فهرست را بررسی کنید.');
    await this.audit.log({ actor, action: 'shift.reset_range', entity: 'ShiftRange', universityId: requireUniversity(actor), meta: { from: dto.from, to: dto.to, dormitoryId: dto.dormitoryId ?? (actor.role === Role.DORM_SUPERVISOR ? actor.dormitoryId : null), cancelledCount: result.count, shiftIds: ids } });
    return { ok: true, cancelled: result.count, from: dto.from, to: dto.to };
  }


  /**
   * Replace only a selected interval of a future shift. The original shift is cancelled
   * and rebuilt as up to two original-worker segments plus one COVER segment, so each
   * worker's planned hours remain independently reportable.
   */
  async replaceSegment(actor: AuthUser, id: string, dto: { userId: string; startsAt: string; endsAt: string; note?: string }) {
    const shift = await this.prisma.shift.findUnique({ where: { id }, include: { dormitory: true, user: { select: { firstName: true, lastName: true } } } });
    if (!shift || !inScope(actor, { universityId: shift.dormitory.universityId, dormitoryId: shift.dormitoryId })) throw new NotFoundException('Shift not found');
    if (shift.cancelledAt || shift.startsAt <= new Date()) throw new ConflictException('فقط شیفت آینده و فعال قابل تقسیم است');
    if (await this.prisma.staffPresence.count({ where: { shiftId: id } })) throw new ConflictException('برای این شیفت سابقه حضور ثبت شده است');
    const from = new Date(dto.startsAt), to = new Date(dto.endsAt);
    if (!(to > from) || from < shift.startsAt || to > shift.endsAt) throw new BadRequestException('بازه جایگزینی باید داخل بازه شیفت اصلی باشد');
    if (shift.userId === dto.userId) throw new BadRequestException('جایگزین باید فرد دیگری باشد');
    const replacement = await this.worker(actor, shift.dormitory, dto.userId);
    await this.assertConcurrentPolicy(shift.dormitoryId, from, to, id);
    const conflicts = await this.conflicts([replacement.id], from, to);
    if (conflicts.shifts.some((x) => x.startsAt < to && x.endsAt > from)) throw new ConflictException('جایگزین در این بازه شیفت دیگری دارد');
    if (conflicts.leaves.some((x) => x.startsAt < to && x.endsAt > from)) throw new ConflictException('جایگزین در این بازه مرخصی تأییدشده دارد');
    const segments = [
      ...(from > shift.startsAt ? [{ userId: shift.userId, startsAt: shift.startsAt, endsAt: from, type: shift.type, note: shift.note }] : []),
      { userId: replacement.id, startsAt: from, endsAt: to, type: ShiftType.COVER, note: dto.note?.trim() || `جایگزین بخشی از شیفت ${shift.user.firstName} ${shift.user.lastName}` },
      ...(to < shift.endsAt ? [{ userId: shift.userId, startsAt: to, endsAt: shift.endsAt, type: shift.type, note: shift.note }] : []),
    ];
    const overtimeStart = new Date(shift.endsAt.getTime() - shift.overtimeMinutes * 60_000);
    const overtimeFor = (a: Date, b: Date) => Math.max(0, Math.floor((Math.min(b.getTime(), shift.endsAt.getTime()) - Math.max(a.getTime(), overtimeStart.getTime())) / 60_000));
    const created = await this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.shift.updateMany({ where: { id, cancelledAt: null, startsAt: { gt: new Date() } }, data: { cancelledAt: new Date() } });
      if (!cancelled.count) throw new ConflictException('شیفت هم‌زمان تغییر کرده است؛ صفحه را تازه‌سازی کنید');
      const rows = [];
      for (const seg of segments) {
        rows.push(await tx.shift.create({ data: {
          dormitoryId: shift.dormitoryId, userId: seg.userId, startsAt: seg.startsAt, endsAt: seg.endsAt,
          overtimeMinutes: overtimeFor(seg.startsAt, seg.endsAt), type: seg.type, note: seg.note, createdById: actor.id,
        } }));
      }
      return rows;
    });
    await this.audit.log({ actor, action: 'shift.replace_segment', entity: 'Shift', entityId: id, universityId: shift.dormitory.universityId, meta: { replacementUserId: replacement.id, startsAt: from.toISOString(), endsAt: to.toISOString(), createdShiftIds: created.map((x) => x.id) } });
    return { cancelledShiftId: id, shifts: created };
  }

  /**
   * Hands a shift (same hours, same overtime) to someone else — e.g. the attendant fell ill or took leave.
   * The old shift is cancelled and a COVER shift is created in one step; conflicts and approved leave of the new person are refused.
   */
  async replace(actor: AuthUser, id: string, dto: ReplaceShiftDto) {
    const shift = await this.prisma.shift.findUnique({ where: { id }, include: { dormitory: true, user: { select: { firstName: true, lastName: true } } } });
    if (!shift || !inScope(actor, { universityId: shift.dormitory.universityId, dormitoryId: shift.dormitoryId })) throw new NotFoundException('Shift not found');
    if (shift.cancelledAt) throw new ConflictException('این شیفت قبلاً لغو شده است');
    if (shift.userId === dto.userId) throw new BadRequestException('جایگزین باید فرد دیگری باشد');
    if (await this.prisma.staffPresence.count({ where: { shiftId: id } })) {
      throw new ConflictException('این شیفت شروع شده و حضور ثبت‌شده دارد؛ ابتدا حضور او را ببندید و برای ادامه‌ی شیفت، شیفت جدید با زمان دلخواه بسازید');
    }
    const user = await this.worker(actor, shift.dormitory, dto.userId);
    await this.assertConcurrentPolicy(shift.dormitoryId, shift.startsAt, shift.endsAt, id);
    const c = await this.conflicts([user.id], shift.startsAt, shift.endsAt);
    if (c.shifts.length) throw new ConflictException('جایگزین در این بازه شیفت دیگری دارد');
    if (c.leaves.length) throw new ConflictException('جایگزین در این بازه مرخصی تأییدشده دارد');

    const created = await this.prisma.$transaction(async (tx) => {
      const done = await tx.shift.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date() } });
      if (done.count === 0) throw new ConflictException('این شیفت قبلاً لغو شده است');
      return tx.shift.create({
        data: {
          dormitoryId: shift.dormitoryId, userId: user.id, startsAt: shift.startsAt, endsAt: shift.endsAt, overtimeMinutes: shift.overtimeMinutes,
          type: ShiftType.COVER, createdById: actor.id, note: dto.note?.trim() || `جایگزین ${shift.user.firstName} ${shift.user.lastName}`,
        },
      });
    });
    await this.audit.log({
      actor, action: 'shift.replace', entity: 'Shift', entityId: created.id, universityId: shift.dormitory.universityId,
      meta: { replaced: id, from: shift.userId, to: user.id, dormitoryId: shift.dormitoryId },
    });
    return created;
  }

  async cancel(actor: AuthUser, id: string) {
    const shift = await this.prisma.shift.findUnique({ where: { id }, include: { dormitory: true } });
    if (!shift || !inScope(actor, { universityId: shift.dormitory.universityId, dormitoryId: shift.dormitoryId })) {
      throw new NotFoundException('Shift not found');
    }
    if (shift.cancelledAt) return shift;
    const updated = await this.prisma.shift.update({ where: { id }, data: { cancelledAt: new Date() } });
    await this.audit.log({ actor, action: 'shift.cancel', entity: 'Shift', entityId: id, universityId: shift.dormitory.universityId });
    return updated;
  }
}
