import { BadRequestException, ConflictException, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AssignmentKind, AssignmentEndReason, Prisma, ResidencyStatus, Role, Student } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { isValidNationalId, toLatin } from '../common/national-id';
import { normalizeMobile } from '../common/phone';
import { transliteratePersianName } from './persian-name';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateStudentDto, ListStudentsDto, PlaceDto, StudentLeaveDto, UpdateStudentDto,
} from './dto/student.dto';

const isUnique = (e: unknown): e is Prisma.PrismaClientKnownRequestError =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

const currentSelect = {
  where: { endedAt: null },
  take: 1,
  select: {
    kind: true, dormitoryId: true, startedAt: true,
    room: { select: { id: true, number: true, building: { select: { id: true, name: true } } } },
    bed: { select: { id: true, label: true } },
  },
};


type EnglishNamesJob = {
  id: string;
  universityId: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  total: number | null;
  processed: number;
  generated: number;
  skipped: number;
  errors: number;
  createdAt: string;
  error?: string;
};
@Injectable()
export class StudentsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private readonly englishNamesJobs = new Map<string, EnglishNamesJob>();
  /** In-memory cache of the active file-derived index; rebuilt lazily after process restart. */
  private readonly directoryCache = new Map<string, Record<string, Record<string, unknown>>>();

  /** Supervisors/attendants see students of their dormitory; managers see the whole university. */
  visibility(actor: AuthUser): Prisma.StudentWhereInput {
    const universityId = requireUniversity(actor);
    if (actor.role === Role.DORM_SUPERVISOR || actor.role === Role.ATTENDANT) {
      const dorm = requireDormitory(actor);
      return {
        universityId,
        OR: [{ registeredDormitoryId: dorm }, { assignments: { some: { dormitoryId: dorm, endedAt: null } } }],
      };
    }
    return { universityId };
  }

  async getVisible(actor: AuthUser, id: string): Promise<Student> {
    const s = await this.prisma.student.findFirst({ where: { id, ...this.visibility(actor) } });
    if (!s) throw new NotFoundException('Student not found');
    return s;
  }

  async create(actor: AuthUser, dto: CreateStudentDto) {
    const universityId = requireUniversity(actor);
    let gender = dto.gender;
    if (actor.role === Role.DORM_SUPERVISOR) {
      // the student's gender always follows the dormitory type (boys' / girls')
      const dorm = await this.prisma.dormitory.findUniqueOrThrow({ where: { id: requireDormitory(actor) } });
      gender = dorm.gender;
    }
    if (!gender) throw new BadRequestException('gender is required');
    try {
      const s = await this.prisma.student.create({
        data: {
          ...dto,
          firstNameEn: dto.firstNameEn === undefined ? transliteratePersianName(dto.firstName) : dto.firstNameEn?.trim() ?? null,
          lastNameEn: dto.lastNameEn === undefined ? transliteratePersianName(dto.lastName) : dto.lastNameEn?.trim() ?? null,
          gender,
          nationalId: toLatin(dto.nationalId),
          phone: normalizeMobile(dto.phone) ?? dto.phone,
          guardianPhone: dto.guardianPhone ? normalizeMobile(dto.guardianPhone) ?? dto.guardianPhone : undefined,
          universityId,
          registeredDormitoryId: actor.role === Role.DORM_SUPERVISOR ? requireDormitory(actor) : null,
        },
      });
      await this.audit.log({ actor, action: 'student.create', entity: 'Student', entityId: s.id, universityId });
      return s;
    } catch (e) {
      if (isUnique(e)) {
        throw new ConflictException('A student with this national ID already exists in your university; use /students/lookup');
      }
      throw e;
    }
  }

  /** Exact national-ID match inside the university, minimal fields: lets a supervisor re-house a known student. */
  async lookup(actor: AuthUser, nationalId: string) {
    const normalizedId = toLatin(nationalId || '').replace(/\\D/g, '');
    if (!isValidNationalId(normalizedId)) {
      throw new BadRequestException('Enter a valid 10-digit national ID');
    }

    const s = await this.prisma.student.findUnique({
      where: {
        universityId_nationalId: {
          universityId: requireUniversity(actor),
          nationalId: normalizedId,
        },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        gender: true,
        status: true,
        assignments: {
          where: { endedAt: null },
          take: 1,
          select: { dormitoryId: true },
        },
      },
    });

    if (!s) throw new NotFoundException('Student not found');
    const { assignments, ...rest } = s;
    return { ...rest, housedInDormitoryId: assignments[0]?.dormitoryId ?? null };
  }

  /** Live housing roster: university-wide for managers, limited to the assigned dormitory for supervisors. */
  async residentsOverview(actor: AuthUser, rawQuery?: string) {
    if (actor.role !== Role.SENIOR_ADMIN && actor.role !== Role.SYSTEM_MANAGER && actor.role !== Role.DORM_SUPERVISOR) {
      throw new NotFoundException('Not found');
    }
    const universityId = requireUniversity(actor);
    const dormitoryScope = actor.role === Role.DORM_SUPERVISOR ? requireDormitory(actor) : undefined;
    const q = rawQuery?.trim();
    const dormitories = await this.prisma.dormitory.findMany({
      where: { universityId, isActive: true, ...(dormitoryScope ? { id: dormitoryScope } : {}) }, orderBy: { name: 'asc' },
      select: { id: true, name: true, gender: true },
    });
    const dormitoryIds = dormitories.map(d => d.id);
    const studentWhere: Prisma.StudentWhereInput = {
      universityId,
      ...(q ? { OR: [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { nationalId: { contains: toLatin(q) } },
        { studentNumber: { contains: toLatin(q), mode: 'insensitive' } },
      ] } : {}),
    };
    const [assignments, counts] = await Promise.all([
      dormitoryIds.length ? this.prisma.assignment.findMany({
        where: { endedAt: null, dormitoryId: { in: dormitoryIds }, student: studentWhere },
        orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
        select: {
          id: true, kind: true, dormitoryId: true,
          student: { select: { id: true, firstName: true, lastName: true, nationalId: true, studentNumber: true, status: true } },
          room: { select: { number: true, capacity: true, building: { select: { name: true } } } },
          bed: { select: { label: true } },
        },
      }) : Promise.resolve([]),
      dormitoryIds.length ? this.prisma.assignment.groupBy({
        by: ['dormitoryId'], where: { endedAt: null, dormitoryId: { in: dormitoryIds }, student: { universityId } }, _count: { _all: true },
      }) : Promise.resolve([]),
    ]);
    const countMap = new Map(counts.map(x => [x.dormitoryId, x._count._all]));
    return {
      totalResidents: counts.reduce((n, x) => n + x._count._all, 0),
      matchedResidents: assignments.length,
      search: q ?? null,
      dormitories: dormitories.map(d => ({
        ...d, residentCount: countMap.get(d.id) ?? 0,
        students: assignments.filter(a => a.dormitoryId === d.id).map(a => ({
          ...a.student, roomNumber: a.room.number, roomCapacity: a.room.capacity, buildingName: a.room.building.name,
          bedLabel: a.bed?.label ?? null, assignmentKind: a.kind,
        })),
      })),
    };
  }

  async list(actor: AuthUser, q: ListStudentsDto) {
    const filters: Prisma.StudentWhereInput[] = [this.visibility(actor)];
    if (q.status) filters.push({ status: q.status });
    const housingFilter = q.housingFilter ?? 'ALL';
    if (housingFilter === 'UNHOUSED') {
      filters.push({ status: ResidencyStatus.NOT_HOUSED, assignments: { none: { endedAt: null } } });
    } else if (housingFilter === 'ON_LEAVE') {
      filters.push({ status: ResidencyStatus.ON_LEAVE });
    } else if (housingFilter === 'CHECKED_OUT') {
      filters.push({ status: ResidencyStatus.CHECKED_OUT });
    } else if (housingFilter === 'BED' || housingFilter === 'EXTRA' || housingFilter === 'FLOOR') {
      filters.push({ assignments: { some: { endedAt: null, kind: housingFilter as AssignmentKind } } });
    }
    const active: Prisma.AssignmentWhereInput = { endedAt: null };
    if (q.dormitoryId) active.dormitoryId = q.dormitoryId;
    if (q.roomId) active.roomId = q.roomId;
    if (q.buildingId) active.room = { buildingId: q.buildingId };
    if (q.dormitoryId || q.roomId || q.buildingId) filters.push({ assignments: { some: active } });
    if (q.q) {
      filters.push({
        OR: [
          { firstName: { contains: q.q, mode: 'insensitive' } },
          { lastName: { contains: q.q, mode: 'insensitive' } },
          { nationalId: { startsWith: toLatin(q.q) } },
          { studentNumber: { startsWith: q.q } },
        ],
      });
    }
    const where: Prisma.StudentWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.student.findMany({
        where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        skip: (q.page - 1) * q.limit, take: q.limit,
        include: { assignments: currentSelect },
      }),
      this.prisma.student.count({ where }),
    ]);
    const items = rows.map(({ assignments, ...s }) => ({ ...s, current: assignments[0] ?? null }));
    return { items, total, page: q.page, limit: q.limit };
  }

  async get(actor: AuthUser, id: string) {
    await this.getVisible(actor, id);
    return this.prisma.student.findUniqueOrThrow({
      where: { id },
      include: {
        assignments: {
          orderBy: { startedAt: 'desc' },
          select: {
            id: true, kind: true, dormitoryId: true, startedAt: true, endedAt: true, endReason: true, note: true,
            room: { select: { number: true, building: { select: { name: true } } } },
            bed: { select: { label: true } },
          },
        },
        leaves: { orderBy: { startsAt: 'desc' } },
      },
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateStudentDto) {
    const s = await this.getVisible(actor, id);
    const updated = await this.prisma.student.update({
      where: { id },
      data: {
        ...dto,
        ...(dto.nationalId !== undefined ? { nationalId: toLatin(dto.nationalId) } : {}),
        ...(dto.firstNameEn !== undefined ? { firstNameEn: dto.firstNameEn?.trim() ?? null } : {}),
        ...(dto.lastNameEn !== undefined ? { lastNameEn: dto.lastNameEn?.trim() ?? null } : {}),
        ...(dto.phone ? { phone: normalizeMobile(dto.phone) ?? dto.phone } : {}),
        ...(dto.guardianPhone ? { guardianPhone: normalizeMobile(dto.guardianPhone) ?? dto.guardianPhone } : {}),
      },
    }).catch((e: unknown) => {
      if (isUnique(e)) throw new ConflictException('A student with this national ID already exists in your university');
      throw e;
    });
    await this.audit.log({ actor, action: 'student.update', entity: 'Student', entityId: id, universityId: s.universityId, meta: { fields: Object.keys(dto) } });
    return updated;
  }

  /** Lookup in the currently active uploaded reference file (no StudentDirectory DB table). */
  async directoryLookup(actor: AuthUser, nationalId: string) {
    const normalizedId = toLatin(nationalId || '').replace(/\D/g, '');
    if (!isValidNationalId(normalizedId)) {
      throw new BadRequestException('Enter a valid 10-digit national ID');
    }

    const universityId = requireUniversity(actor);
    const index = await this.loadDirectoryIndex(universityId);
    const row = index[normalizedId];
    if (!row) throw new NotFoundException('No student found in the currently uploaded university directory');

    // Omit empty optional columns so the client does not overwrite values already entered by the supervisor.
    return Object.fromEntries(
      Object.entries(row).filter(([key, value]) =>
        key === 'nationalId' || key === 'firstName' || key === 'lastName' ||
        (value !== null && value !== undefined && String(value).trim() !== ''),
      ),
    );
  }

  /**
   * Validate a new source file, build its derived JSON index, then atomically switch
   * the active manifest. Previous active version remains usable if validation/build fails.
   */
  async importDirectory(actor: AuthUser, buffer: Buffer, originalName: string) {
    if (actor.role !== Role.SENIOR_ADMIN) {
      throw new ForbiddenException('Only senior admin can upload the student directory');
    }
    const universityId = requireUniversity(actor);
    const extension = (originalName || '').match(/\.(xlsx|xls|csv)$/i)?.[0]?.toLowerCase();
    if (!extension) throw new BadRequestException('Only XLSX, XLS or CSV files are supported');
    if (!buffer?.length || buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('File is empty or larger than 10 MB');
    }

    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
    } catch {
      throw new BadRequestException('Could not read the file; upload a valid Excel or CSV file');
    }

    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new BadRequestException('The uploaded file has no worksheet');
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      workbook.Sheets[sheetName],
      { defval: '', raw: false },
    );
    if (!rawRows.length) throw new BadRequestException('The uploaded file contains no data rows');
    if (rawRows.length > 50000) {
      throw new BadRequestException('A maximum of 50,000 rows can be uploaded at once');
    }

    const aliases: Record<string, string> = {
      'کدملی': 'nationalId', 'کد ملی': 'nationalId', 'nationalid': 'nationalId',
      'national_id': 'nationalId', 'کدملی دانشجو': 'nationalId',
      'نام': 'firstName', 'firstname': 'firstName', 'first_name': 'firstName',
      'نامخانوادگی': 'lastName', 'نام خانوادگی': 'lastName',
      'lastname': 'lastName', 'last_name': 'lastName',
      'شماره دانشجویی': 'studentNumber', 'شماره‌دانشجویی': 'studentNumber',
      'studentnumber': 'studentNumber', 'student_number': 'studentNumber',
      'شماره همراه': 'phone', 'شماره تلفن همراه': 'phone', 'موبایل': 'phone',
      'تلفن همراه': 'phone', 'phone': 'phone', 'mobile': 'phone',
      'تلفن ثابت': 'landline', 'شماره تلفن ثابت': 'landline', 'شماره ثابت': 'landline',
      'تلفن منزل': 'landline', 'شماره تلفن منزل': 'landline', 'شماره منزل': 'landline',
      'تلفن محل سکونت': 'landline', 'homephone': 'landline', 'home_phone': 'landline', 'landline': 'landline',
      'رشته': 'major', 'major': 'major', 'مقطع': 'degree', 'degree': 'degree',
      // Guardian / parent mobile aliases (Persian and English headers)
      'شماره اولیا': 'guardianPhone', 'شماره تلفن اولیا': 'guardianPhone',
      'شماره موبایل اولیا': 'guardianPhone', 'شماره همراه اولیا': 'guardianPhone',
      'تلفن همراه اولیا': 'guardianPhone', 'موبایل اولیا': 'guardianPhone',
      'موبایل اولیاء': 'guardianPhone', 'شماره اولیاء': 'guardianPhone',
      'شماره تلفن اولیاء': 'guardianPhone', 'شماره موبایل اولیاء': 'guardianPhone',
      'موبایل والدین': 'guardianPhone', 'شماره موبایل والدین': 'guardianPhone',
      'شماره همراه والدین': 'guardianPhone', 'تلفن والدین': 'guardianPhone',
      'تلفن همراه والدین': 'guardianPhone', 'شماره تماس والدین': 'guardianPhone',
      'موبایل پدر': 'guardianPhone', 'شماره موبایل پدر': 'guardianPhone',
      'موبایل مادر': 'guardianPhone', 'شماره موبایل مادر': 'guardianPhone',
      'موبایل ولی': 'guardianPhone', 'شماره موبایل ولی': 'guardianPhone',
      'guardianphone': 'guardianPhone', 'guardian_phone': 'guardianPhone',
      'parentphone': 'guardianPhone', 'parent_phone': 'guardianPhone',
      'parentmobile': 'guardianPhone', 'parent_mobile': 'guardianPhone',
      'guardianmobile': 'guardianPhone', 'guardian_mobile': 'guardianPhone',
      'جنسیت': 'gender', 'gender': 'gender',
    };
    const norm = (v: unknown) =>
      String(v ?? '').trim()
        .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
        .replace(/[\u200c\u200e\u200f\ufeff]/g, '')
        .replace(/[\s_\-ـ]+/g, '').toLowerCase();
    const headerAliases = new Map(Object.entries(aliases).map(([key, value]) => [norm(key), value]));

    const degreeValue = (v: unknown): string | null => {
      const x = String(v ?? '').trim().toLowerCase()
        .replace(/[\u200c\u200e\u200f\ufeff]/g, '')
        .replace(/[()]/g, '').replace(/\s+/g, ' ');
      if (!x) return null;
      if (['کارشناسی پیوسته', 'bachelor continuous', 'bachelor_continuous'].includes(x)) return 'BACHELOR_CONTINUOUS';
      if (['کارشناسی ناپیوسته', 'bachelor discontinuous', 'bachelor_discontinuous'].includes(x)) return 'BACHELOR_DISCONTINUOUS';
      if (['کارشناسی ارشد ناپیوسته', 'ارشد ناپیوسته', 'master discontinuous', 'master_discontinuous'].includes(x)) return 'MASTER_DISCONTINUOUS';
      if (['دکترای عمومی', 'دکتری عمومی', 'doctorate_general'].includes(x)) return 'DOCTORATE_GENERAL';
      if (['دکترای تخصصی', 'دکتری تخصصی', 'دکتری تخصصی phd', 'ph.d', 'phd'].includes(x)) return 'PHD';
      // Older files may contain only a broad level; retain it as a legacy value
      // rather than guessing whether the bachelor's degree was continuous.
      if (['کارشناسی', 'لیسانس', 'bachelor'].includes(x)) return 'BACHELOR';
      if (['کارشناسی ارشد', 'ارشد', 'فوق لیسانس', 'master'].includes(x)) return 'MASTER';
      return null;
    };
    const genderValue = (v: unknown): string | null => {
      const x = String(v ?? '').trim().toLowerCase();
      if (['مرد', 'پسر', 'male', 'm'].includes(x)) return 'MALE';
      if (['زن', 'دختر', 'female', 'f'].includes(x)) return 'FEMALE';
      return null;
    };

    const records: Record<string, Record<string, unknown>> = {};
    const errors: { row: number; reason: string }[] = [];
    rawRows.forEach((raw, index) => {
      const row: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) {
        const field = headerAliases.get(norm(key));
        if (field) row[field] = value;
      }

      const id = toLatin(String(row.nationalId ?? '')).replace(/\D/g, '');
      const firstName = String(row.firstName ?? '').trim();
      const lastName = String(row.lastName ?? '').trim();
      if (!isValidNationalId(id) || !firstName || !lastName) {
        errors.push({ row: index + 2, reason: 'کد ملی ۱۰ رقمی، نام و نام خانوادگی الزامی است' });
        return;
      }
      if (records[id]) {
        errors.push({ row: index + 2, reason: 'کد ملی تکراری در فایل' });
        return;
      }

      const phoneRaw = String(row.phone ?? '').trim();
      const guardianRaw = String(row.guardianPhone ?? '').trim();
      const optional: Record<string, unknown> = {
        studentNumber: String(row.studentNumber ?? '').trim() || null,
        phone: normalizeMobile(phoneRaw) ?? (phoneRaw || null),
        landline: String(row.landline ?? '').trim() || null,
        major: String(row.major ?? '').trim() || null,
        degree: degreeValue(row.degree),
        guardianPhone: normalizeMobile(guardianRaw) ?? (guardianRaw || null),
        gender: genderValue(row.gender),
      };
      records[id] = {
        nationalId: id,
        firstName,
        lastName,
        ...optional,
      };
    });

    if (Object.keys(records).length === 0) {
      throw new BadRequestException(
        `No valid student records found. First errors: ${errors.slice(0, 5).map(e => `row ${e.row}: ${e.reason}`).join('; ')}`,
      );
    }

    const root = join(process.cwd(), 'storage', 'student-directory', universityId);
    const versionId = `${Date.now()}-${randomUUID()}`;
    const versionDir = join(root, versionId);
    const manifestPath = join(root, 'active.json');
    let previousVersionId: string | undefined;
    try {
      const previousManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { versionId?: string };
      if (previousManifest.versionId && /^[\w-]+$/.test(previousManifest.versionId)) {
        previousVersionId = previousManifest.versionId;
      }
    } catch {
      // First upload, or no readable active manifest yet.
    }
    await mkdir(versionDir, { recursive: true });

    try {
      // Preserve the exact uploaded source and its derived lookup index together.
      await writeFile(join(versionDir, `source${extension}`), buffer);
      await writeFile(
        join(versionDir, 'index.json'),
        JSON.stringify(records),
        'utf8',
      );

      const manifestTemp = join(root, `active.${randomUUID()}.tmp`);
      await writeFile(
        manifestTemp,
        JSON.stringify({ versionId, originalName: originalName.slice(0, 180), totalRows: rawRows.length }),
        'utf8',
      );
      // The active pointer changes only after both source and index have been written successfully.
      await rename(manifestTemp, manifestPath);
      this.directoryCache.set(universityId, records);
      // The new source is now active; remove the previous source/index version.
      if (previousVersionId && previousVersionId !== versionId) {
        await rm(join(root, previousVersionId), { recursive: true, force: true }).catch(() => undefined);
      }
    } catch (error) {
      await rm(versionDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }

    await this.audit.log({
      actor,
      action: 'student.directory_import',
      entity: 'StudentDirectoryFile',
      universityId,
      meta: {
        file: originalName,
        rows: rawRows.length,
        accepted: Object.keys(records).length,
        rejected: errors.length,
        replacement: true,
      },
    });

    return {
      totalRows: rawRows.length,
      inserted: Object.keys(records).length,
      updated: 0,
      rejected: errors.length,
      errors: errors.slice(0, 100),
      replaced: true,
    };
  }

  private async loadDirectoryIndex(
    universityId: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    const cached = this.directoryCache.get(universityId);
    if (cached) return cached;

    const root = join(process.cwd(), 'storage', 'student-directory', universityId);
    try {
      const manifest = JSON.parse(await readFile(join(root, 'active.json'), 'utf8')) as {
        versionId?: string;
      };
      if (!manifest.versionId || !/^[\w-]+$/.test(manifest.versionId)) {
        throw new Error('Invalid active directory manifest');
      }
      const index = JSON.parse(
        await readFile(join(root, manifest.versionId, 'index.json'), 'utf8'),
      ) as Record<string, Record<string, unknown>>;
      this.directoryCache.set(universityId, index);
      return index;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        throw new NotFoundException('No student directory file has been uploaded for this university');
      }
      throw error;
    }
  }

  async exportResidents(actor: AuthUser, q?: string, dormitoryId?: string, format: 'csv' | 'xlsx' = 'csv') {
    if (actor.role !== Role.SENIOR_ADMIN && actor.role !== Role.SYSTEM_MANAGER && actor.role !== Role.DORM_SUPERVISOR) {
      throw new ForbiddenException();
    }
    const universityId = requireUniversity(actor);
    const dormitoryScope = actor.role === Role.DORM_SUPERVISOR ? requireDormitory(actor) : dormitoryId;
    const dormitories = await this.prisma.dormitory.findMany({
      where: { universityId, isActive: true, ...(dormitoryScope ? { id: dormitoryScope } : {}) },
      select: { id: true, name: true },
    });
    const ids = dormitories.map(x => x.id);
    const term = q?.trim();
    const assignments = ids.length ? await this.prisma.assignment.findMany({
      where: { endedAt: null, dormitoryId: { in: ids }, student: { universityId, ...(term ? { OR: [
        { firstName: { contains: term, mode: 'insensitive' } }, { lastName: { contains: term, mode: 'insensitive' } },
        { nationalId: { contains: toLatin(term) } }, { studentNumber: { contains: toLatin(term), mode: 'insensitive' } },
      ] } : {}) } },
      orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
      select: { dormitoryId: true, kind: true, student: { select: { nationalId: true, studentNumber: true, firstName: true, lastName: true, firstNameEn: true, lastNameEn: true, phone: true, landline: true, major: true, degree: true, guardianPhone: true, status: true } }, room: { select: { number: true, capacity: true, building: { select: { name: true } } } }, bed: { select: { label: true } } },
    }) : [];
    const dormNames = new Map(dormitories.map(x => [x.id, x.name]));
    const headers = ['نام و نام خانوادگی', 'نام انگلیسی', 'نام خانوادگی انگلیسی', 'کد ملی', 'شماره دانشجویی', 'شماره تلفن همراه', 'شماره تلفن ثابت', 'رشته', 'مقطع', 'شماره تلفن اولیا', 'خوابگاه', 'ساختمان', 'شماره اتاق', 'ظرفیت اتاق', 'تخت', 'وضعیت'];
    const rows = assignments.map(a => ({
      "نام انگلیسی": a.student.firstNameEn ?? "",
      "نام خانوادگی انگلیسی": a.student.lastNameEn ?? "",
      'نام و نام خانوادگی': `${a.student.firstName} ${a.student.lastName}`,
      'کد ملی': a.student.nationalId, 'شماره دانشجویی': a.student.studentNumber ?? '',
      'شماره تلفن همراه': a.student.phone ?? '', 'شماره تلفن ثابت': a.student.landline ?? '',
      'رشته': a.student.major ?? '', 'مقطع': a.student.degree ?? '', 'شماره تلفن اولیا': a.student.guardianPhone ?? '',
      'خوابگاه': dormNames.get(a.dormitoryId) ?? '', 'ساختمان': a.room.building.name, 'شماره اتاق': a.room.number, 'ظرفیت اتاق': a.room.capacity,
      'تخت': a.bed?.label ?? (a.kind === 'FLOOR' ? 'کف‌خواب' : a.kind === 'EXTRA' ? 'مازاد' : ''), 'وضعیت': a.student.status,
    }));
    if (format === 'xlsx') {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { header: headers }), 'دانشجویان ساکن');
      return { buffer: Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' };
    }
    const esc = (v: unknown) => { const raw = String(v ?? ''); const safe = /^[=+@\-\t\r]/.test(raw) ? `'${raw}` : raw; return `"${safe.replace(/"/g, '""')}"`; };
    const csv = '\uFEFF' + [headers.map(esc).join(','), ...rows.map(r => headers.map(h => esc((r as any)[h])).join(','))].join('\r\n');
    return { buffer: Buffer.from(csv, 'utf8'), contentType: 'text/csv; charset=utf-8', extension: 'csv' };
  }

  async directoryTemplate() {
    const sample = [{ 'کد ملی': '1234567891', 'نام': 'علی', 'نام خانوادگی': 'رضایی', 'شماره دانشجویی': '1402123456', 'شماره تلفن همراه': '09123456789', 'شماره تلفن ثابت': '02412345678', 'رشته': 'پزشکی', 'مقطع': 'دکترای عمومی', 'شماره تلفن اولیا': '09121234567', 'جنسیت': 'مرد' }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sample), 'اطلاعات دانشجویان');
    return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  }

  // ---------------- housing ----------------

  async assign(actor: AuthUser, studentId: string, dto: PlaceDto) {
    const student = await this.prisma.student.findFirst({ where: { id: studentId, universityId: requireUniversity(actor) } });
    if (!student) throw new NotFoundException('Student not found');
    if (student.status === ResidencyStatus.RESIDENT || student.status === ResidencyStatus.ON_LEAVE) {
      throw new ConflictException('Student is already housed; use /move or /checkout');
    }
    try {
      const a = await this.prisma.$transaction(async (tx) => {
        const created = await this.place(tx, actor, student, dto);
        await tx.student.update({ where: { id: studentId }, data: { status: ResidencyStatus.RESIDENT } });
        return created;
      });
      await this.audit.log({ actor, action: 'student.assign', entity: 'Student', entityId: studentId, universityId: student.universityId, meta: { roomId: dto.roomId, bedId: dto.bedId, kind: dto.kind } });
      return a;
    } catch (e) {
      throw this.mapUnique(e);
    }
  }

  async move(actor: AuthUser, studentId: string, dto: PlaceDto) {
    const student = await this.getVisible(actor, studentId);
    try {
      const a = await this.prisma.$transaction(async (tx) => {
        const current = await this.activeInScope(tx, actor, student);
        if (dto.kind === AssignmentKind.BED && dto.bedId && dto.bedId === current.bedId) {
          throw new BadRequestException('Student is already in this bed');
        }
        await tx.assignment.update({
          where: { id: current.id },
          data: {
            endedAt: new Date(),
            endReason:
              current.kind !== AssignmentKind.BED && dto.kind === AssignmentKind.BED
                ? AssignmentEndReason.FLOOR_TO_BED
                : AssignmentEndReason.ROOM_CHANGE,
            activeStudentKey: null,
            activeBedKey: null,
          },
        });
        return this.place(tx, actor, student, dto);
      });
      await this.audit.log({ actor, action: 'student.move', entity: 'Student', entityId: studentId, universityId: student.universityId, meta: { roomId: dto.roomId, bedId: dto.bedId, kind: dto.kind } });
      return a;
    } catch (e) {
      throw this.mapUnique(e);
    }
  }

  /** تسویه */
  async checkout(actor: AuthUser, studentId: string, note?: string) {
    const student = await this.getVisible(actor, studentId);
    await this.prisma.$transaction(async (tx) => {
      const current = await this.activeInScope(tx, actor, student);
      await tx.assignment.update({
        where: { id: current.id },
        data: { endedAt: new Date(), endReason: AssignmentEndReason.CHECKOUT, note, activeStudentKey: null, activeBedKey: null },
      });
      await tx.studentLeave.updateMany({ where: { studentId, returnedAt: null }, data: { returnedAt: new Date() } });
      await tx.student.update({ where: { id: studentId }, data: { status: ResidencyStatus.CHECKED_OUT } });
    });
    await this.audit.log({ actor, action: 'student.checkout', entity: 'Student', entityId: studentId, universityId: student.universityId });
    return { ok: true };
  }

  async startLeave(actor: AuthUser, studentId: string, dto: StudentLeaveDto) {
    const student = await this.getVisible(actor, studentId);
    if (student.status !== ResidencyStatus.RESIDENT) throw new ConflictException('Only resident students can go on leave');
    await this.activeInScope(this.prisma, actor, student);
    const [leave] = await this.prisma.$transaction([
      this.prisma.studentLeave.create({
        data: {
          studentId, reason: dto.reason, createdById: actor.id,
          expectedReturnAt: dto.expectedReturnAt ? new Date(dto.expectedReturnAt) : null,
        },
      }),
      this.prisma.student.update({ where: { id: studentId }, data: { status: ResidencyStatus.ON_LEAVE } }),
    ]);
    await this.audit.log({ actor, action: 'student.leave_start', entity: 'Student', entityId: studentId, universityId: student.universityId });
    return leave;
  }

  async endLeave(actor: AuthUser, studentId: string) {
    const student = await this.getVisible(actor, studentId);
    if (student.status !== ResidencyStatus.ON_LEAVE) throw new ConflictException('Student is not on leave');
    await this.activeInScope(this.prisma, actor, student);
    await this.prisma.$transaction([
      this.prisma.studentLeave.updateMany({ where: { studentId, returnedAt: null }, data: { returnedAt: new Date() } }),
      this.prisma.student.update({ where: { id: studentId }, data: { status: ResidencyStatus.RESIDENT } }),
    ]);
    await this.audit.log({ actor, action: 'student.leave_end', entity: 'Student', entityId: studentId, universityId: student.universityId });
    return { ok: true };
  }

  /** مشخصات دانشجویان هر اتاق */
  async roomResidents(actor: AuthUser, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId }, include: { building: { include: { dormitory: true } } },
    });
    const d = room?.building.dormitory;
    if (!room || !d || !inScope(actor, { universityId: d.universityId, dormitoryId: d.id })) throw new NotFoundException('Room not found');
    const residents = await this.prisma.assignment.findMany({
      where: { roomId, endedAt: null },
      orderBy: { startedAt: 'asc' },
      select: {
        id: true, kind: true, startedAt: true, bed: { select: { label: true } },
        student: { select: { id: true, nationalId: true, firstName: true, lastName: true, phone: true, status: true, studentNumber: true } },
      },
    });
    return { roomId, number: room.number, capacity: room.capacity, residents };
  }

  // ---------------- helpers ----------------

  private async activeInScope(db: Prisma.TransactionClient, actor: AuthUser, student: Student) {
    const current = await db.assignment.findFirst({ where: { studentId: student.id, endedAt: null } });
    if (!current || !inScope(actor, { universityId: student.universityId, dormitoryId: current.dormitoryId })) {
      throw new ConflictException('Student has no active assignment in your scope');
    }
    return current;
  }

  private async place(tx: Prisma.TransactionClient, actor: AuthUser, student: Student, dto: PlaceDto) {
    const room = await tx.room.findFirst({ where: { id: dto.roomId, archivedAt: null }, include: { building: { include: { dormitory: true } } } });
    const dorm = room?.building.dormitory;
    if (!room || !dorm || dorm.universityId !== student.universityId || !inScope(actor, { universityId: dorm.universityId, dormitoryId: dorm.id })) {
      throw new NotFoundException('Room not found');
    }
    if (room.type !== 'RESIDENTIAL') throw new BadRequestException('This room is not a residential room');
    if (!dorm.isActive) throw new BadRequestException('Dormitory is not active');
    if (dorm.gender !== student.gender) throw new BadRequestException('Student gender does not match the dormitory');

    if (dto.kind === AssignmentKind.BED) {
      if (!dto.bedId) throw new BadRequestException('bedId is required when kind is BED');
      const bed = await tx.bed.findFirst({ where: { id: dto.bedId, roomId: room.id } });
      if (!bed) throw new BadRequestException('Bed does not belong to this room');
    } else if (dto.bedId) {
      throw new BadRequestException('bedId must be omitted for FLOOR / EXTRA');
    }
    return tx.assignment.create({
      data: {
        studentId: student.id, dormitoryId: dorm.id, roomId: room.id,
        bedId: dto.kind === AssignmentKind.BED ? dto.bedId : null,
        kind: dto.kind, note: dto.note, createdById: actor.id,
        activeStudentKey: student.id,
        activeBedKey: dto.kind === AssignmentKind.BED ? dto.bedId : null,
      },
    });
  }


  startEnglishNamesBatch(actor: AuthUser) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const universityId = requireUniversity(actor);
    const id = randomUUID();

    const job: EnglishNamesJob = {
      id, universityId, status: 'RUNNING',
      total: null, processed: 0, generated: 0, skipped: 0, errors: 0,
      createdAt: new Date().toISOString(),
    };

    this.englishNamesJobs.set(id, job);
    void this.runEnglishNamesBatch(id);

    return { jobId: id, status: job.status };
  }

  englishNamesBatchStatus(actor: AuthUser, jobId: string) {
    if (actor.role !== Role.SYSTEM_MANAGER) throw new ForbiddenException();
    const universityId = requireUniversity(actor);
    const job = this.englishNamesJobs.get(jobId);

    if (!job || job.universityId !== universityId) {
      throw new NotFoundException('Batch job not found');
    }

    return job;
  }

  private async runEnglishNamesBatch(jobId: string) {
    const job = this.englishNamesJobs.get(jobId);
    if (!job) return;

    try {
      job.total = await this.prisma.student.count({ where: { universityId: job.universityId } });
      let cursor: string | undefined;

      while (true) {
        const students = await this.prisma.student.findMany({
          where: {
            universityId: job.universityId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          select: {
            id: true, firstName: true, lastName: true,
            firstNameEn: true, lastNameEn: true,
          },
          orderBy: { id: 'asc' },
          take: 50,
        });

        if (!students.length) break;

        for (const student of students) {
          try {
            let changed = false;

            if (!student.firstNameEn?.trim()) {
              const value = transliteratePersianName(student.firstName);
              if (value) {
                const result = await this.prisma.student.updateMany({
                  where: { id: student.id, universityId: job.universityId, firstNameEn: student.firstNameEn },
                  data: { firstNameEn: value },
                });
                changed ||= result.count > 0;
              }
            }

            if (!student.lastNameEn?.trim()) {
              const value = transliteratePersianName(student.lastName);
              if (value) {
                const result = await this.prisma.student.updateMany({
                  where: { id: student.id, universityId: job.universityId, lastNameEn: student.lastNameEn },
                  data: { lastNameEn: value },
                });
                changed ||= result.count > 0;
              }
            }

            if (changed) job.generated++;
            else job.skipped++;
          } catch {
            job.errors++;
          }

          job.processed++;
        }

        cursor = students[students.length - 1].id;
      }

      job.status = 'COMPLETED';
    } catch (error) {
      job.status = 'FAILED';
      job.error = error instanceof Error ? error.message : 'Unknown error';
    }
  }
  private mapUnique(e: unknown) {
    if (isUnique(e)) {
      const target = String(e.meta?.target ?? '');
      return new ConflictException(target.includes('activeBedKey') ? 'This bed is already occupied' : 'Student already has an active assignment');
    }
    return e;
  }
}
