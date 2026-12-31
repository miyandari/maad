import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { HousingReferralKind, HousingWaitlistStatus as Status, Prisma, ResidencyStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { toLatin } from '../common/national-id';
import { requireUniversity } from '../common/scope';
import { HousingReferralsService } from '../housing-referrals/housing-referrals.service';
import { PrismaService } from '../prisma/prisma.service';
import { StudentsService } from '../students/students.service';
import { CreateWaitlistDto, ListWaitlistDto, UpdateWaitlistDto, WaitlistContactDto, WaitlistIssueDto } from './housing-waitlist.dto';

@Injectable()
export class HousingWaitlistService {
  constructor(
    private prisma: PrismaService, private audit: AuditService,
    private students: StudentsService, private referrals: HousingReferralsService,
  ) {}

  async list(actor: AuthUser, q: ListWaitlistDto) {
    const where: Prisma.HousingWaitlistApplicantWhereInput = {
      universityId: requireUniversity(actor),
      ...(q.gender ? { gender: q.gender } : {}), ...(q.degree ? { degree: q.degree } : {}),
      ...(q.priority ? { priority: q.priority } : {}), ...(q.status ? { status: q.status } : {}),
      ...(q.minScore !== undefined || q.maxScore !== undefined ? { score: { gte: q.minScore, lte: q.maxScore } } : {}),
      ...(q.referrer === 'yes' ? { referrerName: { not: null } } : q.referrer === 'no' ? { referrerName: null } : {}),
      ...(q.q?.trim() ? { OR: [
        { firstName: { contains: q.q.trim(), mode: 'insensitive' } },
        { lastName: { contains: q.q.trim(), mode: 'insensitive' } },
        { nationalId: { contains: toLatin(q.q.trim()) } },
        { studentNumber: { contains: toLatin(q.q.trim()), mode: 'insensitive' } },
      ] } : {}),
    };
    const orderBy: Prisma.HousingWaitlistApplicantOrderByWithRelationInput[] = q.sort === 'date'
      ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : q.sort === 'score' ? [{ score: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }]
      : [{ priority: 'desc' }, { score: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }];
    const [items, total] = await Promise.all([
      this.prisma.housingWaitlistApplicant.findMany({ where, orderBy, skip: (q.page - 1) * q.limit, take: q.limit }),
      this.prisma.housingWaitlistApplicant.count({ where }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  }

  async get(actor: AuthUser, id: string) {
    const row = await this.prisma.housingWaitlistApplicant.findFirst({
      where: { id, universityId: requireUniversity(actor) },
      include: { contacts: { orderBy: { createdAt: 'desc' } } },
    });
    if (!row) throw new NotFoundException('متقاضی پیدا نشد');
    return row;
  }

  async create(actor: AuthUser, dto: CreateWaitlistDto) {
    const universityId = requireUniversity(actor);
    try {
      const row = await this.prisma.housingWaitlistApplicant.create({
        data: { ...dto, nationalId: toLatin(dto.nationalId), referrerName: dto.referrerName?.trim() || null, universityId, createdById: actor.id },
      });
      await this.audit.log({ actor, action: 'housing_waitlist.create', entity: 'HousingWaitlistApplicant', entityId: row.id, universityId });
      return row;
    } catch (e) { this.mapUnique(e); }
  }

  async update(actor: AuthUser, id: string, dto: UpdateWaitlistDto) {
    const row = await this.get(actor, id);
    if (([Status.REFERRED, Status.HOUSED] as Status[]).includes(row.status)) throw new ConflictException('متقاضی معرفی یا اسکان شده است');
    try {
      const result = await this.prisma.housingWaitlistApplicant.updateMany({
        where: { id, universityId: row.universityId, status: { notIn: [Status.REFERRED, Status.HOUSED] } },
        data: { ...dto, ...(dto.nationalId ? { nationalId: toLatin(dto.nationalId) } : {}),
          ...(dto.referrerName !== undefined ? { referrerName: dto.referrerName?.trim() || null } : {}) },
      });
      if (!result.count) throw new ConflictException('وضعیت متقاضی تغییر کرده است');
    } catch (e) { this.mapUnique(e); }
    await this.audit.log({ actor, action: 'housing_waitlist.update', entity: 'HousingWaitlistApplicant', entityId: id, universityId: row.universityId });
    return this.get(actor, id);
  }

  async contact(actor: AuthUser, id: string, dto: WaitlistContactDto) {
    const row = await this.get(actor, id);
    await this.prisma.$transaction(async tx => {
      const result = await tx.housingWaitlistApplicant.updateMany({
        where: { id, universityId: row.universityId, status: { notIn: [Status.REFERRED, Status.HOUSED] } },
        data: { status: dto.outcome },
      });
      if (!result.count) throw new ConflictException('برای متقاضی معرفی‌شده یا اسکان‌شده تماس جدید ثبت نمی‌شود');
      await tx.housingWaitlistContact.create({ data: { applicantId: id, outcome: dto.outcome, note: dto.note.trim(), actorId: actor.id } });
    });
    await this.audit.log({ actor, action: 'housing_waitlist.contact', entity: 'HousingWaitlistApplicant', entityId: id, universityId: row.universityId });
    return this.get(actor, id);
  }

  async issue(actor: AuthUser, id: string, dto: WaitlistIssueDto) {
    const row = await this.get(actor, id);
    if (([Status.REFERRED, Status.HOUSED, Status.WITHDRAWN] as Status[]).includes(row.status)) throw new ConflictException('این متقاضی قابل معرفی نیست');
    let student = await this.prisma.student.findUnique({
      where: { universityId_nationalId: { universityId: row.universityId, nationalId: row.nationalId } },
    });
    if (student && (student.gender !== row.gender || student.status !== ResidencyStatus.NOT_HOUSED)) {
      throw new BadRequestException('جنسیت یا وضعیت اسکان دانشجوی موجود با معرفی جدید سازگار نیست');
    }
    if (!student) {
      student = await this.students.create(actor, {
        nationalId: row.nationalId, firstName: row.firstName, lastName: row.lastName, gender: row.gender,
        firstNameEn: row.firstNameEn ?? undefined, lastNameEn: row.lastNameEn ?? undefined,
        studentNumber: row.studentNumber ?? undefined, phone: row.phone, major: row.major ?? undefined, degree: row.degree ?? undefined,
      });
    }
    return this.referrals.create(actor, { studentId: student.id, dormitoryId: dto.dormitoryId, kind: HousingReferralKind.NEW_STUDENT, note: dto.note }, id);
  }

  private mapUnique(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ConflictException('این کد ملی قبلاً در لیست انتظار ثبت شده است');
    }
    throw e;
  }
}
