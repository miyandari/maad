import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceStatus, ResidencyStatus, Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { addDays, dateOnly, daysBetween, startOfTehranDay, todayTehran } from '../common/dates';
import { inScope } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { StudentsService } from '../students/students.service';
import { HistoryQueryDto, RecordAttendanceDto } from './dto/attendance.dto';

/** How far back each role may record/correct attendance (days). */
const BACKDATE_DAYS: Partial<Record<Role, number>> = {
  [Role.ATTENDANT]: 3,
  [Role.DORM_SUPERVISOR]: 1,
  [Role.SYSTEM_MANAGER]: 3650,
};

@Injectable()
export class AttendanceService {
  constructor(private prisma: PrismaService, private audit: AuditService, private students: StudentsService) {}

  private async dormitory(actor: AuthUser, id: string) {
    const d = await this.prisma.dormitory.findUnique({ where: { id } });
    if (!d || !inScope(actor, { universityId: d.universityId, dormitoryId: d.id })) throw new NotFoundException('Dormitory not found');
    return d;
  }

  /** Tablet screen: every active resident with the mark already recorded for the day (if any). */
  async roster(actor: AuthUser, dormitoryId: string, date = todayTehran()) {
    await this.dormitory(actor, dormitoryId);
    const past = date < todayTehran();
    const dayStart = startOfTehranDay(date);
    const dayEnd = startOfTehranDay(addDays(date, 1));
    const [assignments, marks] = await Promise.all([
      this.prisma.assignment.findMany({
        where: past
          ? { dormitoryId, startedAt: { lt: dayEnd }, OR: [{ endedAt: null }, { endedAt: { gt: dayStart } }] }
          : { dormitoryId, endedAt: null },
        orderBy: { startedAt: 'desc' },
        select: {
          kind: true,
          roomId: true,
          bed: { select: { label: true } },
          room: { select: { number: true, buildingId: true, building: { select: { name: true } } } },
          student: { select: { id: true, firstName: true, lastName: true, status: true } },
        },
      }),
      this.prisma.attendanceRecord.findMany({ where: { dormitoryId, date: dateOnly(date) } }),
    ]);
    const byStudent = new Map(marks.map((m) => [m.studentId, m]));
    const seen = new Set<string>();
    const items = assignments
      .filter(a => {
        if (seen.has(a.student.id)) return false;
        seen.add(a.student.id);
        return true;
      })
      .map((a) => {
        const m = byStudent.get(a.student.id);
        return {
          studentId: a.student.id,
          firstName: a.student.firstName,
          lastName: a.student.lastName,
          building: a.room.building.name,
          buildingId: a.room.buildingId,
          roomId: a.roomId,
          room: a.room.number,
          bed: a.bed?.label ?? null,
          kind: a.kind,
          residencyStatus: a.student.status,
          recorded: !!m,
          // students on leave always remain ON_LEAVE, even if an old attendance mark exists
          status: !past && a.student.status === ResidencyStatus.ON_LEAVE ? AttendanceStatus.ON_LEAVE : (m?.status ?? null),
          note: m?.note ?? null,
        };
      })
      .sort((x, y) => x.building.localeCompare(y.building) || x.room.localeCompare(y.room, undefined, { numeric: true }));
    return { dormitoryId, date, total: items.length, recorded: items.filter((i) => i.recorded).length, items };
  }

  async record(actor: AuthUser, dormitoryId: string, dto: RecordAttendanceDto) {
    const d = await this.dormitory(actor, dormitoryId);
    if (actor.role === Role.DORM_SUPERVISOR) {
      // the supervisor does not record attendance — except while he himself holds an attendant shift here (he stayed on in place of the attendant)
      const now = new Date();
      const own = await this.prisma.shift.findFirst({
        where: { userId: actor.id, dormitoryId, cancelledAt: null, startsAt: { lte: now }, endsAt: { gte: new Date(now.getTime() - 3 * 3_600_000) } },
        select: { id: true },
      });
      if (!own) throw new ForbiddenException('سرپرست فقط در شیفتی که خودش به‌جای متصدی دارد می‌تواند حضور و غیاب ثبت کند');
    }
    const today = todayTehran();
    const date = dto.date ?? today;
    if (date > today) throw new BadRequestException('Attendance cannot be recorded for a future date');
    const maxBack = BACKDATE_DAYS[actor.role] ?? 0;
    if (date < addDays(today, -maxBack)) throw new ForbiddenException(`Your role may only record attendance up to ${maxBack} day(s) back`);

    const ids = dto.records.map((r) => r.studentId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Duplicate studentId in records');
    const residents = await this.prisma.assignment.findMany({
      where: { dormitoryId, endedAt: null, studentId: { in: ids } }, select: { studentId: true },
    });
    const ok = new Set(residents.map((r) => r.studentId));
    const unknown = ids.filter((i) => !ok.has(i));
    if (unknown.length) throw new BadRequestException(`Not residents of this dormitory: ${unknown.join(', ')}`);
    const onLeave = await this.prisma.student.findMany({ where: { id: { in: ids }, status: ResidencyStatus.ON_LEAVE }, select: { id: true } });
    const onLeaveIds = new Set(onLeave.map(s => s.id));
    if (dto.records.some(r => onLeaveIds.has(r.studentId) && r.status !== AttendanceStatus.ON_LEAVE)) {
      throw new BadRequestException('وضعیت دانشجویان در مرخصی باید حفظ شود');
    }

    await this.prisma.$transaction(async (tx) => {
      const day = dateOnly(date);
      for (const studentId of [...ids].sort()) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`${studentId}:${date}`}))::text AS lock`;
      }
      for (const r of dto.records) {
        const previous = await tx.attendanceRecord.findUnique({ where: { studentId_date: { studentId: r.studentId, date: day } } });
        if (!previous) {
          await tx.attendanceRecord.create({
            data: { studentId: r.studentId, dormitoryId, date: day, status: r.status, note: r.note, recordedById: actor.id },
          });
          continue;
        }
        if (previous.status !== r.status || (previous.note ?? null) !== (r.note ?? null)) {
          await tx.attendanceHistory.create({
            data: {
              studentId: r.studentId, dormitoryId, date: day,
              previousStatus: previous.status, newStatus: r.status,
              previousNote: previous.note, newNote: r.note ?? null, changedById: actor.id,
            },
          });
        }
        await tx.attendanceRecord.update({
          where: { id: previous.id },
          data: { dormitoryId, status: r.status, note: r.note, recordedById: actor.id },
        });
      }
    });
    await this.audit.log({
      actor, action: 'attendance.record', entity: 'Dormitory', entityId: dormitoryId, universityId: d.universityId,
      meta: { date, count: dto.records.length, absent: dto.records.filter((r) => ([AttendanceStatus.ABSENT, AttendanceStatus.ABSENT_EXCUSED, AttendanceStatus.ABSENT_UNEXCUSED] as AttendanceStatus[]).includes(r.status)).length },
    });
    return { date, saved: dto.records.length };
  }

  async studentHistory(actor: AuthUser, studentId: string, q: HistoryQueryDto) {
    await this.students.getVisible(actor, studentId);
    if (q.to < q.from) throw new BadRequestException('"to" must be >= "from"');
    if (daysBetween(q.from, q.to) > 366) throw new BadRequestException('Range is limited to one year');
    return this.prisma.attendanceRecord.findMany({
      where: { studentId, date: { gte: dateOnly(q.from), lte: dateOnly(q.to) } },
      orderBy: { date: 'desc' },
      select: { date: true, status: true, note: true, dormitoryId: true, recordedAt: true },
    });
  }
  async studentChangeHistory(actor: AuthUser, studentId: string, q: HistoryQueryDto) {
    await this.students.getVisible(actor, studentId);
    if (q.to < q.from) throw new BadRequestException('"to" must be >= "from"');
    if (daysBetween(q.from, q.to) > 366) throw new BadRequestException('Range is limited to one year');
    const rows = await this.prisma.attendanceHistory.findMany({
      where: { studentId, date: { gte: dateOnly(q.from), lte: dateOnly(q.to) } },
      orderBy: { changedAt: 'desc' },
    });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.changedById))] } }, select: { id: true, firstName: true, lastName: true } });
    const names = new Map(users.map(u => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
    return rows.map(r => ({ ...r, changedBy: names.get(r.changedById) ?? null }));
  }

}
