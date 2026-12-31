import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AssignmentEndReason, HousingReferralKind, HousingReferralStatus, HousingWaitlistStatus, Prisma, ResidencyStatus, Role, RoomType } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CompleteHousingReferralDto, CreateHousingReferralDto } from './dto/housing-referral.dto';

@Injectable()
export class HousingReferralsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async create(actor: AuthUser, dto: CreateHousingReferralDto, waitlistId?: string) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const universityId = requireUniversity(actor);
    const [student, dorm] = await Promise.all([
      this.prisma.student.findFirst({ where: { id: dto.studentId, universityId } }),
      this.prisma.dormitory.findFirst({ where: { id: dto.dormitoryId, universityId, isActive: true } }),
    ]);
    if (!student || !dorm) throw new NotFoundException('دانشجو یا خوابگاه مقصد پیدا نشد');
    if (student.gender !== dorm.gender) throw new BadRequestException('جنسیت دانشجو با خوابگاه مقصد مطابقت ندارد');
    const active = await this.prisma.assignment.findFirst({ where: { studentId: student.id, endedAt: null } });
    if (dto.kind === HousingReferralKind.NEW_STUDENT && (active || student.status !== ResidencyStatus.NOT_HOUSED)) throw new ConflictException('برای معرفی دانشجوی جدید، دانشجو نباید اسکان فعال یا سابقه تسویه داشته باشد');
    if (dto.kind === HousingReferralKind.TRANSFER && (!active || !([ResidencyStatus.RESIDENT, ResidencyStatus.ON_LEAVE] as ResidencyStatus[]).includes(student.status))) throw new ConflictException('برای جابه‌جایی باید دانشجو اسکان فعلی داشته باشد');
    if (active && active.dormitoryId === dorm.id) throw new ConflictException('دانشجو هم‌اکنون در همین خوابگاه اسکان دارد');
    const referral = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${dorm.id}))::text AS lock`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${student.id}))::text AS lock`;
      const [capacity, occupied, pendingCount, pendingStudent, freshStudent, freshAssignment] = await Promise.all([
        tx.room.aggregate({ _sum: { capacity: true }, where: { archivedAt: null, type: RoomType.RESIDENTIAL, building: { dormitoryId: dorm.id } } }),
        tx.assignment.count({ where: { dormitoryId: dorm.id, endedAt: null } }),
        tx.housingReferral.count({ where: { dormitoryId: dorm.id, status: HousingReferralStatus.PENDING } }),
        tx.housingReferral.findFirst({ where: { studentId: student.id, status: HousingReferralStatus.PENDING } }),
        tx.student.findFirst({ where: { id: student.id, universityId } }),
        tx.assignment.findFirst({ where: { studentId: student.id, endedAt: null } }),
      ]);
      if (!freshStudent || freshStudent.gender !== dorm.gender) throw new ConflictException('اطلاعات یا وضعیت دانشجو تغییر کرده است');
      if (dto.kind === HousingReferralKind.NEW_STUDENT && (freshAssignment || freshStudent.status !== ResidencyStatus.NOT_HOUSED)) throw new ConflictException('وضعیت اسکان دانشجو تغییر کرده است؛ معرفی جدید ممکن نیست');
      if (dto.kind === HousingReferralKind.TRANSFER && (!freshAssignment || !([ResidencyStatus.RESIDENT, ResidencyStatus.ON_LEAVE] as ResidencyStatus[]).includes(freshStudent.status))) throw new ConflictException('وضعیت اسکان دانشجو تغییر کرده است؛ معرفی انتقال ممکن نیست');
      if (freshAssignment && freshAssignment.dormitoryId === dorm.id) throw new ConflictException('دانشجو هم‌اکنون در همین خوابگاه اسکان دارد');
      if (pendingStudent) throw new ConflictException('برای این دانشجو معرفیِ در انتظار دیگری وجود دارد');
      if ((capacity._sum.capacity ?? 0) <= occupied + pendingCount) throw new ConflictException('خوابگاه مقصد ظرفیت خالی کافی برای معرفی جدید ندارد');
      const created = await tx.housingReferral.create({ data: { universityId, dormitoryId: dorm.id, studentId: student.id, kind: dto.kind, note: dto.note?.trim() || null, createdById: actor.id } });
      if (waitlistId) {
        const linked = await tx.housingWaitlistApplicant.updateMany({
          where: { id: waitlistId, universityId, referralId: null, status: { notIn: [HousingWaitlistStatus.REFERRED, HousingWaitlistStatus.HOUSED, HousingWaitlistStatus.WITHDRAWN] } },
          data: { studentId: student.id, referralId: created.id, status: HousingWaitlistStatus.REFERRED },
        });
        if (linked.count !== 1) throw new ConflictException('وضعیت متقاضی تغییر کرده است؛ فهرست را تازه کنید');
      }
      return created;
    });
    await this.audit.log({ actor, action: 'housing_referral.create', entity: 'HousingReferral', entityId: referral.id, universityId, meta: { studentId: student.id, dormitoryId: dorm.id, kind: dto.kind } });
    return referral;
  }

  async list(actor: AuthUser) {
    const where = actor.role === Role.DORM_SUPERVISOR
      ? { dormitoryId: requireDormitory(actor), status: HousingReferralStatus.PENDING }
      : { universityId: requireUniversity(actor) };
    const rows = await this.prisma.housingReferral.findMany({ where, orderBy: { createdAt: 'desc' } });
    const [students, dorms, creators] = await Promise.all([
      this.prisma.student.findMany({ where: { id: { in: [...new Set(rows.map(r => r.studentId))] } }, select: { id: true, nationalId: true, studentNumber: true, firstName: true, lastName: true, fatherName: true, phone: true, major: true, degree: true, gender: true, status: true } }),
      this.prisma.dormitory.findMany({ where: { id: { in: [...new Set(rows.map(r => r.dormitoryId))] } }, select: { id: true, name: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.createdById))] } }, select: { id: true, firstName: true, lastName: true } }),
    ]);
    const sm = new Map(students.map(x => [x.id, x])); const dm = new Map(dorms.map(x => [x.id, x.name])); const cm = new Map(creators.map(x => [x.id, `${x.firstName} ${x.lastName}`.trim()]));
    return rows.map(r => ({ ...r, student: sm.get(r.studentId) ?? null, dormitoryName: dm.get(r.dormitoryId) ?? null, createdBy: cm.get(r.createdById) ?? null }));
  }

  async complete(actor: AuthUser, id: string, dto: CompleteHousingReferralDto) {
    if (actor.role !== Role.DORM_SUPERVISOR) throw new ForbiddenException();
    const referral = await this.prisma.housingReferral.findUnique({ where: { id } });
    if (!referral || referral.dormitoryId !== requireDormitory(actor) || !inScope(actor, { universityId: referral.universityId, dormitoryId: referral.dormitoryId })) throw new NotFoundException('معرفی‌نامه پیدا نشد');
    if (referral.status !== HousingReferralStatus.PENDING) throw new ConflictException('این معرفی‌نامه قبلاً تعیین تکلیف شده است');
    let result: { assignment: any; studentId: string };
    try {
      result = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${referral.dormitoryId}))::text AS lock`;
      const freshReferral = await tx.housingReferral.findUnique({ where: { id } });
      if (!freshReferral || freshReferral.status !== HousingReferralStatus.PENDING) throw new ConflictException('این معرفی‌نامه قبلاً تکمیل یا لغو شده است');
      const student = await tx.student.findFirst({ where: { id: referral.studentId, universityId: referral.universityId } });
      const room = await tx.room.findFirst({ where: { id: dto.roomId, archivedAt: null }, include: { building: { include: { dormitory: true } } } });
      const dorm = room?.building.dormitory;
      if (!student || !room || !dorm || dorm.id !== referral.dormitoryId || room.type !== RoomType.RESIDENTIAL || dorm.gender !== student.gender || !dorm.isActive) throw new BadRequestException('اتاق یا خوابگاه مقصد معتبر نیست');
      if (dto.kind === 'BED') {
        if (!dto.bedId || !(await tx.bed.findFirst({ where: { id: dto.bedId, roomId: room.id } }))) throw new BadRequestException('تخت انتخاب‌شده متعلق به این اتاق نیست');
      } else if (dto.bedId) throw new BadRequestException('برای کف‌خواب یا نفر مازاد نباید تخت انتخاب شود');
      const current = await tx.assignment.findFirst({ where: { studentId: student.id, endedAt: null } });
      if (referral.kind === HousingReferralKind.NEW_STUDENT && (current || student.status !== ResidencyStatus.NOT_HOUSED)) throw new ConflictException('دانشجو در فاصله‌ی معرفی تا اسکان، وضعیت اسکانش تغییر کرده است');
      if (referral.kind === HousingReferralKind.TRANSFER && (!current || !([ResidencyStatus.RESIDENT, ResidencyStatus.ON_LEAVE] as ResidencyStatus[]).includes(student.status))) throw new ConflictException('اسکان قبلی دانشجو پیدا نشد؛ معرفی را با مدیر سیستم بررسی کنید');
      if (current && current.dormitoryId === referral.dormitoryId) throw new ConflictException('دانشجو هم‌اکنون در همین خوابگاه اسکان دارد');
      const [capacity, occupied] = await Promise.all([
        tx.room.aggregate({ _sum: { capacity: true }, where: { archivedAt: null, type: RoomType.RESIDENTIAL, building: { dormitoryId: dorm.id } } }),
        tx.assignment.count({ where: { dormitoryId: dorm.id, endedAt: null } }),
      ]);
      if ((capacity._sum.capacity ?? 0) <= occupied) throw new ConflictException('ظرفیت خوابگاه مقصد تا زمان اسکان تکمیل شده است');
      if (current) await tx.assignment.update({ where: { id: current.id }, data: { endedAt: new Date(), endReason: AssignmentEndReason.ROOM_CHANGE, activeStudentKey: null, activeBedKey: null } });
      const assignment = await tx.assignment.create({
        data: { studentId: student.id, dormitoryId: dorm.id, roomId: room.id, bedId: dto.kind === 'BED' ? dto.bedId : null, kind: dto.kind, note: dto.note, createdById: actor.id, activeStudentKey: student.id, activeBedKey: dto.kind === 'BED' ? dto.bedId : null },
      });
      await tx.studentLeave.updateMany({ where: { studentId: student.id, returnedAt: null }, data: { returnedAt: new Date() } });
      await tx.student.update({ where: { id: student.id }, data: { status: ResidencyStatus.RESIDENT, registeredDormitoryId: dorm.id } });
      await tx.housingReferral.update({ where: { id }, data: { status: HousingReferralStatus.COMPLETED, completedAt: new Date(), completedById: actor.id } });
      await tx.housingWaitlistApplicant.updateMany({ where: { referralId: id }, data: { status: HousingWaitlistStatus.HOUSED } });
      return { assignment, studentId: student.id };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('تخت انتخاب‌شده پر شده یا دانشجو هم‌زمان در جای دیگری اسکان داده شده است');
      throw e;
    }
    await this.audit.log({ actor, action: 'housing_referral.complete', entity: 'HousingReferral', entityId: id, universityId: referral.universityId, meta: { studentId: result.studentId, roomId: dto.roomId, bedId: dto.bedId ?? null, kind: dto.kind } });
    return { ok: true, assignment: result.assignment };
  }

  async cancel(actor: AuthUser, id: string) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const r = await this.prisma.housingReferral.findUnique({ where: { id } });
    if (!r || r.universityId !== requireUniversity(actor)) throw new NotFoundException();
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${r.dormitoryId}))::text AS lock`;
      const current = await tx.housingReferral.findUnique({ where: { id } });
      if (!current || current.status !== HousingReferralStatus.PENDING) throw new ConflictException('این معرفی‌نامه قابل لغو نیست');
      await tx.housingReferral.update({ where: { id }, data: { status: HousingReferralStatus.CANCELLED } });
      await tx.housingWaitlistApplicant.updateMany({ where: { referralId: id }, data: { status: HousingWaitlistStatus.WAITING, referralId: null } });
    });
    await this.audit.log({ actor, action: 'housing_referral.cancel', entity: 'HousingReferral', entityId: id, universityId: r.universityId });
    return { ok: true };
  }
}
