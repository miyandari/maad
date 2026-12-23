import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BatchStatus, Prisma, RecipientType, ResidencyStatus, Role, SmsStatus,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { startOfTehranDay } from '../common/dates';
import { normalizeMobile } from '../common/phone';
import { inScope, requireDormitory, requireUniversity } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  AudienceDto, BoardQueryDto, CreateMessageTemplateDto, ListBatchesDto, ListInboxDto, SendMessageDto, UpdateMessageTemplateDto,
} from './dto/messaging.dto';
import { GENERAL_VARIABLES, SYSTEM_TEMPLATES, unknownVariables } from './system-templates';
import { persianDate, render, smsParts } from './text';

interface Rcpt {
  type: RecipientType;
  userId?: string;
  studentId?: string;
  dormitoryId: string | null;
  dormitoryName: string;
  roomNumber?: string;
  buildingName?: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  optOut: boolean;
}

const MAX_RECIPIENTS = 5000;

/** Who each role may message (employees). Dormitory-bound roles belong to one dormitory; the others work for the whole university. */
const STAFF_TARGETS: Partial<Record<Role, Role[]>> = {
  [Role.SYSTEM_MANAGER]: [Role.DORM_SUPERVISOR, Role.ATTENDANT, Role.SERVICE_STAFF, Role.HEALTH_LIAISON, Role.PSYCHOLOGIST, Role.FACILITIES],
  [Role.DORM_SUPERVISOR]: [Role.ATTENDANT, Role.SERVICE_STAFF],
  [Role.COUNSELING]: [Role.PSYCHOLOGIST],
};
const DORM_BOUND: Role[] = [Role.DORM_SUPERVISOR, Role.ATTENDANT, Role.SERVICE_STAFF];
const MESSAGE_RESIDENTS: Role[] = [Role.DORM_SUPERVISOR, Role.ATTENDANT];
const MESSAGE_COUNCIL: Role[] = [Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR];
const VISIBLE_BATCH: BatchStatus[] = [BatchStatus.QUEUED, BatchStatus.COMPLETED];

@Injectable()
export class MessagingService {
  private costPerPart: number;
  private dailyLimits: Partial<Record<Role, number>>;

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    config: ConfigService,
  ) {
    this.costPerPart = Number(config.get('SMS_COST_PER_PART') ?? 0);
    try {
      this.dailyLimits = JSON.parse(config.get<string>('SMS_DAILY_LIMITS') ?? '{}');
    } catch {
      this.dailyLimits = {};
    }
  }

  // ======================= audience =======================

  /**
   * Recipients of a message. STAFF: the roles below the sender (see STAFF_TARGETS), whole group or picked `userIds`;
   * RESIDENTS: students of the sender's own dormitory (supervisor / attendant) by building, room, status or picked `studentIds`;
   * COUNCIL: current student-council representatives (system manager: any dormitory, supervisor: own).
   */
  private async resolve(actor: AuthUser, a: AudienceDto): Promise<Rcpt[]> {
    const universityId = requireUniversity(actor);
    const bound = actor.role === Role.DORM_SUPERVISOR || actor.role === Role.ATTENDANT; // senders limited to one dormitory
    if (!bound && actor.role !== Role.SYSTEM_MANAGER && actor.role !== Role.COUNSELING) throw new ForbiddenException();

    let dormWhere: Prisma.DormitoryWhereInput = { universityId };
    if (bound) {
      const own = requireDormitory(actor);
      if (a.dormitoryIds?.some((d) => d !== own)) throw new ForbiddenException('You can only message your own dormitory');
      dormWhere = { id: own, universityId };
    } else if (a.dormitoryIds?.length) {
      dormWhere = { universityId, id: { in: a.dormitoryIds } };
    }
    const dorms = await this.prisma.dormitory.findMany({ where: dormWhere, select: { id: true, name: true } });
    if (a.dormitoryIds?.length && dorms.length !== new Set(a.dormitoryIds).size) throw new NotFoundException('Some dormitories were not found');
    const names = new Map(dorms.map((d) => [d.id, d.name]));
    const dormIds = dorms.map((d) => d.id);

    let out: Rcpt[];
    if (a.type === 'STAFF') {
      const allowed = STAFF_TARGETS[actor.role];
      if (!allowed) throw new ForbiddenException('You cannot message employees');
      const roles = a.roles?.length ? a.roles : allowed;
      if (roles.some((r) => !allowed.includes(r))) throw new ForbiddenException('You cannot message one of the selected roles');
      const or: Prisma.UserWhereInput[] = roles.map((r) => {
        const base: Prisma.UserWhereInput = DORM_BOUND.includes(r) ? { role: r, dormitoryId: { in: dormIds } } : { role: r };
        return r === Role.ATTENDANT && (a.workerPosts?.length || a.studentWorkersOnly)
          ? { ...base, isStudentWorker: true, ...(a.workerPosts?.length ? { workerPost: { in: a.workerPosts } } : {}) }
          : base;
      });
      const users = await this.prisma.user.findMany({
        where: { universityId, isActive: true, OR: or, ...(a.userIds?.length ? { id: { in: a.userIds } } : {}) },
        select: { id: true, firstName: true, lastName: true, phone: true, smsOptOut: true, dormitoryId: true },
      });
      out = users.map((u) => ({
        type: RecipientType.USER, userId: u.id, dormitoryId: u.dormitoryId, dormitoryName: u.dormitoryId ? names.get(u.dormitoryId) ?? '' : '',
        firstName: u.firstName, lastName: u.lastName, phone: u.phone, optOut: u.smsOptOut,
      }));
    } else if (a.type === 'RESIDENTS') {
      if (!MESSAGE_RESIDENTS.includes(actor.role)) throw new ForbiddenException('Only a dormitory supervisor or attendant can message residents');
      const statuses = a.residencyStatuses?.length ? a.residencyStatuses : [ResidencyStatus.RESIDENT, ResidencyStatus.ON_LEAVE];
      const rows = await this.prisma.assignment.findMany({
        where: {
          dormitoryId: { in: dormIds }, endedAt: null,
          ...(a.roomIds?.length ? { roomId: { in: a.roomIds } } : {}),
          ...(a.buildingIds?.length ? { room: { buildingId: { in: a.buildingIds } } } : {}),
          ...(a.studentIds?.length ? { studentId: { in: a.studentIds } } : {}),
          student: { status: { in: statuses } },
        },
        select: {
          dormitoryId: true, room: { select: { number: true, building: { select: { name: true } } } },
          student: { select: { id: true, firstName: true, lastName: true, phone: true, smsOptOut: true } },
        },
      });
      out = rows.map((r) => ({
        type: RecipientType.STUDENT, studentId: r.student.id, dormitoryId: r.dormitoryId, dormitoryName: names.get(r.dormitoryId) ?? '',
        roomNumber: r.room.number, buildingName: r.room.building.name,
        firstName: r.student.firstName, lastName: r.student.lastName, phone: r.student.phone, optOut: r.student.smsOptOut,
      }));
    } else {
      if (!MESSAGE_COUNCIL.includes(actor.role)) throw new ForbiddenException('You cannot message the student council');
      const reps = await this.prisma.councilRep.findMany({ where: { universityId, dormitoryId: { in: dormIds }, endedAt: null, endsAt: { gte: new Date() } }, select: { studentId: true, dormitoryId: true } });
      const students = await this.prisma.student.findMany({
        where: { id: { in: reps.map((r) => r.studentId) }, ...(a.studentIds?.length ? { id: { in: a.studentIds } } : {}) },
        select: { id: true, firstName: true, lastName: true, phone: true, smsOptOut: true },
      });
      const dormOf = new Map(reps.map((r) => [r.studentId, r.dormitoryId]));
      out = students.map((st) => ({
        type: RecipientType.STUDENT, studentId: st.id, dormitoryId: dormOf.get(st.id) ?? null, dormitoryName: names.get(dormOf.get(st.id) ?? '') ?? '',
        firstName: st.firstName, lastName: st.lastName, phone: st.phone, optOut: st.smsOptOut,
      }));
    }
    if (out.length > MAX_RECIPIENTS) throw new BadRequestException(`Too many recipients (${out.length}); the limit is ${MAX_RECIPIENTS} per message`);
    return out;
  }

  /** Shared by preview and send: resolves recipients, renders every message, counts SMS parts and cost. */
  private async prepare(actor: AuthUser, dto: SendMessageDto) {
    if (!dto.inApp && !dto.sms) throw new BadRequestException('Choose at least one channel (inApp / sms)');
    if (dto.sms && !actor.permissions?.includes('sms.send')) throw new ForbiddenException('You need the sms.send permission to send SMS');
    if (dto.sms) {
      const university = await this.prisma.university.findUnique({ where: { id: requireUniversity(actor) }, select: { subscriptionStatus: true, trialEndsAt: true } });
      if (!university || university.subscriptionStatus !== 'FULL') throw new ForbiddenException('ارسال پیامک فقط در اشتراک کامل دانشگاه فعال است.');
    }
    let body = dto.body;
    if (dto.templateId) {
      const t = await this.prisma.messageTemplate.findFirst({ where: { id: dto.templateId, universityId: requireUniversity(actor), key: null, isActive: true } }); // automatic (system) templates are not for manual sending
      if (!t) throw new NotFoundException('Template not found');
      body = t.body;
    }
    if (!body?.trim()) throw new BadRequestException('Provide body or templateId');
    const unknown = unknownVariables(body, GENERAL_VARIABLES.map((v) => v.key));
    if (unknown.length) throw new BadRequestException(`متغیر ناشناخته در متن پیام: ${unknown.map((x) => `{{${x}}}`).join('، ')}`);
    const sender = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true } });
    const senderName = `${sender.firstName} ${sender.lastName}`.trim();

    const recipients = await this.resolve(actor, dto.audience);
    if (!recipients.length) throw new BadRequestException('No recipients match this selection');
    const date = persianDate();
    const rows = recipients.map((r) => {
      const name = `${r.firstName} ${r.lastName}`.trim();
      const text = render(body!, { firstName: r.firstName, lastName: r.lastName, fullName: name, dormitoryName: r.dormitoryName, buildingName: r.buildingName ?? '', roomNumber: r.roomNumber ?? '', senderName, date });
      return { r, name, text, phone: normalizeMobile(r.phone) };
    });
    const deliverable = rows.filter((x) => x.phone && !x.r.optOut);
    const parts = dto.sms ? deliverable.reduce((sum, x) => sum + smsParts(x.text), 0) : 0;
    const cost = dto.sms && this.costPerPart > 0 ? parts * this.costPerPart : null;
    return {
      body: body!, rows, parts, cost,
      smsRecipients: dto.sms ? deliverable.length : 0,
      noPhone: dto.sms ? rows.filter((x) => !x.phone).length : 0,
      optedOut: dto.sms ? rows.filter((x) => x.phone && x.r.optOut).length : 0,
    };
  }

  private async dailyUsage(actor: AuthUser) {
    const limit = this.dailyLimits[actor.role] ?? null;
    const agg = await this.prisma.messageBatch.aggregate({
      _sum: { smsRecipients: true },
      where: { senderId: actor.id, createdAt: { gte: startOfTehranDay() }, status: { not: BatchStatus.CANCELLED } },
    });
    return { limit, used: agg._sum.smsRecipients ?? 0 };
  }

  // ======================= preview / send =======================

  async preview(actor: AuthUser, dto: SendMessageDto) {
    const p = await this.prepare(actor, dto);
    // University SMS balances are private to each university; never expose the platform gateway balance here.
    const balance: number | null = null;
    const usage = dto.sms ? await this.dailyUsage(actor) : null;
    return {
      totalRecipients: p.rows.length,
      smsRecipients: p.smsRecipients,
      withoutValidPhone: p.noPhone,
      optedOut: p.optedOut,
      smsParts: p.parts,
      estimatedCost: p.cost, // Rials; null when SMS_COST_PER_PART is not configured
      balance,
      creditSufficient: p.cost !== null && balance !== null ? balance >= p.cost : null,
      dailyLimit: usage?.limit ?? null,
      dailyUsed: usage?.used ?? null,
      sample: p.rows[0].text,
    };
  }

  async send(actor: AuthUser, dto: SendMessageDto) {
    const p = await this.prepare(actor, dto);
    const universityId = requireUniversity(actor);

    let scheduledAt: Date | null = null;
    if (dto.scheduledAt) {
      const when = new Date(dto.scheduledAt);
      if (when.getTime() - Date.now() > 90 * 86_400_000) throw new BadRequestException('scheduledAt is more than 90 days ahead');
      if (when.getTime() > Date.now() + 30_000) scheduledAt = when;
    }

    if (dto.sms) {
      const { limit, used } = await this.dailyUsage(actor);
      if (limit !== null && used + p.smsRecipients > limit) {
        throw new HttpException(`Daily SMS limit reached (${used}/${limit} used, this message needs ${p.smsRecipients})`, 429);
      }
    }

    const sender = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true } });
    const status = scheduledAt ? BatchStatus.SCHEDULED : dto.sms ? BatchStatus.QUEUED : BatchStatus.COMPLETED;

    const batch = await this.prisma.$transaction(async (tx) => {
      const b = await tx.messageBatch.create({
        data: {
          universityId, senderId: actor.id, senderName: `${sender.firstName} ${sender.lastName}`, senderRole: actor.role,
          body: p.body, inApp: dto.inApp, sms: dto.sms, audience: dto.audience as unknown as Prisma.InputJsonValue,
          scheduledAt, status, totalRecipients: p.rows.length, smsRecipients: p.smsRecipients, smsParts: p.parts, estimatedCost: p.cost,
        },
      });
      for (let i = 0; i < p.rows.length; i += 1000) {
        await tx.messageRecipient.createMany({
          data: p.rows.slice(i, i + 1000).map((x) => ({
            batchId: b.id, recipientType: x.r.type, userId: x.r.userId, studentId: x.r.studentId, dormitoryId: x.r.dormitoryId || null,
            name: x.name, phone: x.phone ?? x.r.phone, renderedBody: x.text,
            smsStatus: !dto.sms ? SmsStatus.NONE : x.phone && !x.r.optOut ? SmsStatus.PENDING : SmsStatus.FAILED,
            error: !dto.sms ? null : !x.phone ? 'NO_VALID_PHONE' : x.r.optOut ? 'OPTED_OUT' : null,
          })),
        });
      }
      return b;
    });
    await this.audit.log({
      actor, action: 'message.send', entity: 'MessageBatch', entityId: batch.id, universityId,
      meta: { channels: { inApp: dto.inApp, sms: dto.sms }, recipients: p.rows.length, smsRecipients: p.smsRecipients, scheduledAt: scheduledAt?.toISOString() ?? null },
    });
    return {
      id: batch.id, status: batch.status, totalRecipients: p.rows.length, smsRecipients: p.smsRecipients,
      withoutValidPhone: p.noPhone, optedOut: p.optedOut, smsParts: p.parts, estimatedCost: p.cost,
    };
  }

  // ======================= history / delivery report =======================

  private batchScope(actor: AuthUser): Prisma.MessageBatchWhereInput {
    return actor.role === Role.SYSTEM_MANAGER
      ? { universityId: requireUniversity(actor) }
      : { universityId: requireUniversity(actor), senderId: actor.id };
  }

  async listBatches(actor: AuthUser, q: ListBatchesDto) {
    const where: Prisma.MessageBatchWhereInput = { AND: [this.batchScope(actor), ...(q.status ? [{ status: q.status }] : [])] };
    const [items, total] = await Promise.all([
      this.prisma.messageBatch.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
        select: {
          id: true, senderName: true, senderRole: true, body: true, inApp: true, sms: true, audience: true, scheduledAt: true,
          status: true, totalRecipients: true, smsRecipients: true, smsParts: true, estimatedCost: true, createdAt: true,
        },
      }),
      this.prisma.messageBatch.count({ where }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  }

  async batchDetail(actor: AuthUser, id: string) {
    const b = await this.prisma.messageBatch.findFirst({ where: { AND: [{ id }, this.batchScope(actor)] } });
    if (!b) throw new NotFoundException('Message not found');
    const [counts, failures] = await Promise.all([
      this.prisma.messageRecipient.groupBy({ by: ['smsStatus'], where: { batchId: id }, _count: { _all: true } }),
      this.prisma.messageRecipient.findMany({
        where: { batchId: id, smsStatus: SmsStatus.FAILED }, take: 100,
        select: { name: true, phone: true, error: true, recipientType: true },
      }),
    ]);
    return {
      batch: b,
      sms: Object.fromEntries(counts.map((c) => [c.smsStatus, c._count._all])),
      failures,
    };
  }

  async cancel(actor: AuthUser, id: string) {
    const b = await this.prisma.messageBatch.findFirst({ where: { AND: [{ id }, this.batchScope(actor)] } });
    if (!b) throw new NotFoundException('Message not found');
    if (b.status !== BatchStatus.SCHEDULED && b.status !== BatchStatus.QUEUED) throw new ConflictException('Only scheduled or queued messages can be cancelled');
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.messageBatch.updateMany({ where: { id, status: b.status }, data: { status: BatchStatus.CANCELLED } });
      if (res.count === 0) throw new ConflictException('The message changed; reload it');
      await tx.messageRecipient.updateMany({ where: { batchId: id, smsStatus: SmsStatus.PENDING }, data: { smsStatus: SmsStatus.FAILED, error: 'CANCELLED' } });
    });
    await this.audit.log({ actor, action: 'message.cancel', entity: 'MessageBatch', entityId: id, universityId: b.universityId });
    return { ok: true };
  }

  async balance(actor: AuthUser) {
    const universityId = requireUniversity(actor);
    const university = await this.prisma.university.findUnique({ where: { id: universityId }, select: { subscriptionStatus: true } });
    const setting = await this.prisma.smsGatewaySetting.findUnique({ where: { universityId }, select: { enabled: true, provider: true } });
    return { provider: setting?.provider ?? 'log', enabled: university?.subscriptionStatus === 'FULL' && !!setting?.enabled, balance: null };
  }

  // ======================= templates (managed by the senior admin) =======================

  variables() {
    return {
      general: GENERAL_VARIABLES,
      automatic: SYSTEM_TEMPLATES.map((t) => ({ key: t.key, name: t.name, variables: t.variables })),
    };
  }

  /** Makes sure the automatic templates exist for the university (with their default text). */
  private async ensureSystemTemplates(universityId: string, createdById: string) {
    await this.prisma.messageTemplate.createMany({
      data: SYSTEM_TEMPLATES.map((t) => ({ universityId, key: t.key, name: t.name, body: t.body, createdById })),
      skipDuplicates: true,
    });
  }

  /** Senders see the general templates; the senior admin also sees (and edits) the automatic ones. */
  async listTemplates(actor: AuthUser) {
    const universityId = requireUniversity(actor);
    const admin = actor.role === Role.SENIOR_ADMIN;
    if (admin) await this.ensureSystemTemplates(universityId, actor.id);
    return this.prisma.messageTemplate.findMany({
      where: { universityId, ...(admin ? {} : { key: null, isActive: true }) },
      orderBy: [{ key: 'asc' }, { name: 'asc' }],
    });
  }

  private checkVariables(body: string, allowed: readonly string[]) {
    const bad = unknownVariables(body, allowed);
    if (bad.length) throw new BadRequestException(`متغیر ناشناخته: ${bad.map((x) => `{{${x}}}`).join('، ')}`);
  }

  async createTemplate(actor: AuthUser, dto: CreateMessageTemplateDto) {
    this.checkVariables(dto.body, GENERAL_VARIABLES.map((v) => v.key));
    try {
      const t = await this.prisma.messageTemplate.create({ data: { name: dto.name.trim(), body: dto.body, category: dto.category?.trim() || 'GENERAL', universityId: requireUniversity(actor), createdById: actor.id } });
      await this.audit.log({ actor, action: 'message.template_create', entity: 'MessageTemplate', entityId: t.id, universityId: t.universityId });
      return t;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A template with this name already exists');
      throw e;
    }
  }

  async updateTemplate(actor: AuthUser, id: string, dto: UpdateMessageTemplateDto) {
    const universityId = requireUniversity(actor);
    const t = await this.prisma.messageTemplate.findFirst({ where: { id, universityId } });
    if (!t) throw new NotFoundException('Template not found');
    const sys = t.key ? SYSTEM_TEMPLATES.find((x) => x.key === t.key) : undefined;
    const body = dto.body ?? t.body;
    this.checkVariables(body, sys ? sys.variables.map((v) => v.key) : GENERAL_VARIABLES.map((v) => v.key));
    try {
      const upd = await this.prisma.messageTemplate.update({ where: { id }, data: { body, ...(dto.name && !t.key ? { name: dto.name.trim() } : {}), ...(dto.isActive !== undefined && !t.key ? { isActive: dto.isActive } : {}), ...(dto.category && !t.key ? { category: dto.category.trim() } : {}) } });
      await this.audit.log({ actor, action: 'message.template_update', entity: 'MessageTemplate', entityId: id, universityId, meta: { key: t.key } });
      return upd;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A template with this name already exists');
      throw e;
    }
  }

  async deleteTemplate(actor: AuthUser, id: string) {
    const universityId = requireUniversity(actor);
    const t = await this.prisma.messageTemplate.findFirst({ where: { id, universityId } });
    if (!t) throw new NotFoundException('Template not found');
    if (t.key) throw new ConflictException('قالب خودکار سیستم حذف نمی‌شود؛ فقط متنش قابل ویرایش است');
    await this.prisma.messageTemplate.delete({ where: { id } });
    await this.audit.log({ actor, action: 'message.template_delete', entity: 'MessageTemplate', entityId: id, universityId });
    return { ok: true };
  }

  // ======================= in-app: staff inbox + tablet board =======================

  async inbox(actor: AuthUser, q: ListInboxDto) {
    const where: Prisma.MessageRecipientWhereInput = {
      userId: actor.id, batch: { inApp: true, status: { in: VISIBLE_BATCH } }, ...(q.unreadOnly ? { readAt: null } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.messageRecipient.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
        select: { id: true, renderedBody: true, readAt: true, createdAt: true, batch: { select: { senderName: true } } },
      }),
      this.prisma.messageRecipient.count({ where }),
    ]);
    return { items, total, page: q.page, limit: q.limit };
  }

  async markRead(actor: AuthUser, id: string) {
    const res = await this.prisma.messageRecipient.updateMany({ where: { id, userId: actor.id, readAt: null }, data: { readAt: new Date() } });
    return { updated: res.count };
  }

  /** Announcements for residents, shown on the dormitory tablet. Personal variables are neutralised. */
  async board(actor: AuthUser, q: BoardQueryDto) {
    const dorm = await this.prisma.dormitory.findUnique({ where: { id: q.dormitoryId } });
    if (!dorm || !inScope(actor, { universityId: dorm.universityId, dormitoryId: dorm.id })) throw new NotFoundException('Dormitory not found');
    const batches = await this.prisma.messageBatch.findMany({
      where: {
        inApp: true, status: { in: VISIBLE_BATCH },
        recipients: { some: { dormitoryId: dorm.id, recipientType: RecipientType.STUDENT } },
      },
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, body: true, senderName: true, createdAt: true },
    });
    const date = persianDate();
    return batches.map((b) => ({
      id: b.id, senderName: b.senderName, createdAt: b.createdAt,
      body: render(b.body, { firstName: 'دانشجوی گرامی', lastName: '', fullName: 'دانشجوی گرامی', dormitoryName: dorm.name, date }),
    }));
  }
}
