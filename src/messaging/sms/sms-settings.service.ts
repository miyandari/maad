import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../../common/auth-user';
import { AuditService } from '../../audit/audit.service';
import { LogSmsProvider } from './sms-provider';

const DEFAULT_URL = 'https://rest.payamak-panel.com';

@Injectable()
export class SmsSettingsService {
  constructor(private prisma: PrismaService, private config: ConfigService, private audit: AuditService) {}

  private key() { return createHash('sha256').update(this.config.getOrThrow<string>('JWT_SECRET')).update(':mad-sms-settings-v1').digest(); }
  private encrypt(value: string) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
  }
  private decrypt(value?: string | null) {
    if (!value) return null;
    const [iv, tag, data] = value.split('.');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }

  private settingId(actor: AuthUser) {
    if (!actor.universityId) throw new BadRequestException('دانشگاه کاربر مشخص نیست.');
    return `uni-${actor.universityId}`;
  }

  async runtime() {
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    if (!row || !row.enabled || row.provider !== 'smsline') return null;
    const apiKey = this.decrypt(row.apiKeyEncrypted);
    if (!row.username || !apiKey || !row.senderNumber) throw new Error('SMS gateway settings are incomplete');
    return { username: row.username, apiKey, senderNumber: row.senderNumber, baseUrl: row.baseUrl || DEFAULT_URL };
  }

  async runtimeForUniversity(universityId: string) {
    const uni = await this.prisma.university.findUnique({ where: { id: universityId }, select: { subscriptionStatus: true } });
    if (!uni || uni.subscriptionStatus !== 'FULL') return null;
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { universityId } });
    if (!row || !row.enabled || row.provider !== 'smsline') return null;
    const apiKey = this.decrypt(row.apiKeyEncrypted);
    if (!row.username || !apiKey || !row.senderNumber) throw new Error('SMS gateway settings are incomplete');
    return { username: row.username, apiKey, senderNumber: row.senderNumber, baseUrl: row.baseUrl || DEFAULT_URL };
  }

  async sendForUniversity(universityId: string, to: string, text: string) {
    const uni = await this.prisma.university.findUnique({ where: { id: universityId }, select: { subscriptionStatus: true } });
    if (!uni || uni.subscriptionStatus !== 'FULL') throw new Error('UNIVERSITY_SUBSCRIPTION_DOES_NOT_ALLOW_SMS');
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { universityId } });
    if (row?.provider === 'log') return new LogSmsProvider().send(to, text);
    const cfg = await this.runtimeForUniversity(universityId);
    if (!cfg) throw new Error('UNIVERSITY_SMS_NOT_CONFIGURED_OR_NOT_FULL');
    return this.sendWithConfig(cfg, to, text);
  }

  private async sendWithConfig(cfg: { username: string; apiKey: string; senderNumber: string; baseUrl: string }, to: string, text: string) {
    const response = await fetch(`${cfg.baseUrl}/api/SendSMS/SendSMS`, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ username: cfg.username, password: cfg.apiKey, to, from: cfg.senderNumber, text, isflash: false }), signal: AbortSignal.timeout(15000) });
    const result: any = await response.json().catch(() => null);
    if (!response.ok || Number(result?.RetStatus) !== 1) throw new Error(`SMSLINE_SEND_FAILED_${result?.RetStatus ?? response.status}`);
    if (result?.Value == null) throw new Error('SMSLINE_NO_MESSAGE_ID');
    return { messageId: String(result.Value) };
  }

  async get(actor: AuthUser) {
    this.settingId(actor);
    const university = await this.prisma.university.findUnique({ where: { id: actor.universityId! }, select: { subscriptionStatus: true } });
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { universityId: actor.universityId! } });
    return {
      provider: row?.provider ?? 'log', enabled: row?.enabled ?? false,
      username: row?.username ?? '', senderNumber: row?.senderNumber ?? '9999178159',
      baseUrl: row?.baseUrl ?? DEFAULT_URL, hasApiKey: !!row?.apiKeyEncrypted,
      updatedAt: row?.updatedAt ?? null, canConfigure: university?.subscriptionStatus === 'FULL',
    };
  }

  async update(actor: AuthUser, dto: any) {
    const university = actor.universityId ? await this.prisma.university.findUnique({ where: { id: actor.universityId }, select: { subscriptionStatus: true } }) : null;
    if (!university || university.subscriptionStatus !== 'FULL') throw new BadRequestException('تنظیم پنل پیامک فقط پس از فعال‌سازی اشتراک کامل امکان‌پذیر است.');
    const provider = String(dto.provider ?? 'smsline').toLowerCase();
    if (!['smsline', 'log'].includes(provider)) throw new BadRequestException('ارائه‌دهنده انتخاب‌شده پشتیبانی نمی‌شود.');
    const username = String(dto.username ?? '').trim();
    const senderNumber = String(dto.senderNumber ?? '').trim();
    const baseUrl = String(dto.baseUrl ?? DEFAULT_URL).trim().replace(/\/+$/, '');
    if (provider === 'smsline' && (!username || !senderNumber)) throw new BadRequestException('نام کاربری و شماره خط الزامی است.');
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(baseUrl)) throw new BadRequestException('آدرس وب‌سرویس باید HTTPS معتبر باشد.');
    const universityId = actor.universityId!;
    const old = await this.prisma.smsGatewaySetting.findUnique({ where: { universityId } });
    const apiKey = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    if (provider === 'smsline' && !apiKey && !old?.apiKeyEncrypted) throw new BadRequestException('برای اتصال اولیه، API Key الزامی است.');
    const row = await this.prisma.smsGatewaySetting.upsert({
      where: { universityId },
      create: { id: `uni-${universityId}`, universityId, provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, apiKeyEncrypted: apiKey ? this.encrypt(apiKey) : null, updatedById: actor.id },
      update: { provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, ...(apiKey ? { apiKeyEncrypted: this.encrypt(apiKey) } : {}), updatedById: actor.id },
    });
    await this.audit.log({ actor, action: 'sms.settings.update', entity: 'SmsGatewaySetting', entityId: row.id, universityId, meta: { provider, enabled: row.enabled, senderNumber } });
    return this.get(actor);
  }

  async getPlatform() {
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    return { provider: row?.provider ?? 'log', enabled: row?.enabled ?? false, username: row?.username ?? '', senderNumber: row?.senderNumber ?? '', baseUrl: row?.baseUrl ?? DEFAULT_URL, hasApiKey: !!row?.apiKeyEncrypted, updatedAt: row?.updatedAt ?? null };
  }

  async updatePlatform(actor: AuthUser, dto: any) {
    const provider = String(dto.provider ?? 'smsline').toLowerCase();
    if (!['smsline', 'log'].includes(provider)) throw new BadRequestException('ارائه‌دهنده انتخاب‌شده پشتیبانی نمی‌شود.');
    const username = String(dto.username ?? '').trim(); const senderNumber = String(dto.senderNumber ?? '').trim();
    const baseUrl = String(dto.baseUrl ?? DEFAULT_URL).trim().replace(/\/+$/, '');
    if (provider === 'smsline' && (!username || !senderNumber)) throw new BadRequestException('نام کاربری و شماره خط الزامی است.');
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(baseUrl)) throw new BadRequestException('آدرس وب‌سرویس باید HTTPS معتبر باشد.');
    const old = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    const apiKey = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    if (provider === 'smsline' && !apiKey && !old?.apiKeyEncrypted) throw new BadRequestException('برای اتصال اولیه، API Key الزامی است.');
    const row = await this.prisma.smsGatewaySetting.upsert({ where: { id: 'global' }, create: { id: 'global', provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, apiKeyEncrypted: apiKey ? this.encrypt(apiKey) : null, updatedById: actor.id }, update: { provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, ...(apiKey ? { apiKeyEncrypted: this.encrypt(apiKey) } : {}), updatedById: actor.id } });
    await this.audit.log({ actor, action: 'sms.platform_settings.update', entity: 'SmsGatewaySetting', entityId: 'global', meta: { provider, enabled: row.enabled, senderNumber } });
    return this.getPlatform();
  }

  async sendPlatformMessage(actor: AuthUser, to: string, username: string, password: string) {
    const cfg = await this.runtime();
    if (!cfg) throw new BadRequestException('پنل پیامک مرکزی فعال یا کامل نیست.');
    if (!/^09\d{9}$/.test(to) || !username.trim() || !password) throw new BadRequestException('اطلاعات گیرنده یا ورود معتبر نیست.');
    const message = `حساب کاربری سامانه ماد برای دانشگاه شما ایجاد شد.\nنام کاربری: ${username}\nرمز عبور: ${password}\nلطفاً پس از ورود، رمز عبور خود را تغییر دهید.`;
    try { const result = await this.sendWithConfig(cfg, to, message); await this.audit.log({ actor, action: 'sms.platform_credentials.send', entity: 'SmsGatewaySetting', entityId: 'global', meta: { username, to: `${to.slice(0, 3)}****${to.slice(-4)}` } }); return { ok: true, messageId: result.messageId }; }
    catch (e) { throw new BadRequestException(`ارسال پیامک اطلاعات ورود ناموفق بود: ${(e as Error).message}`); }
  }

  async sendPlatformTest(to: string) {
    const cfg = await this.runtime();
    if (!cfg) throw new BadRequestException('تنظیمات پیامک مرکزی فعال یا کامل نیست.');
    if (!/^09\d{9}$/.test(to)) throw new BadRequestException('شماره مقصد معتبر نیست.');
    try { const result = await this.sendWithConfig(cfg, to, 'پیامک آزمایشی سامانه ماد'); return { ok: true, messageId: result.messageId, message: 'درخواست ارسال آزمایشی با موفقیت ثبت شد.' }; }
    catch (e) { throw new BadRequestException(`ارسال آزمایشی ناموفق بود: ${(e as Error).message}`); }
  }

  async sendTest(actor: AuthUser, to: string) {
    const cfg = await this.runtimeForUniversity(actor.universityId ?? '');
    if (!cfg) throw new BadRequestException('تنظیمات پیامک فعال یا کامل نیست.');
    if (!/^09\d{9}$/.test(to)) throw new BadRequestException('شماره مقصد معتبر نیست.');
    try { const result = await this.sendWithConfig(cfg, to, 'پیامک آزمایشی سامانه ماد'); return { ok: true, messageId: result.messageId, message: 'درخواست ارسال آزمایشی با موفقیت ثبت شد.' }; }
    catch (e) { throw new BadRequestException(`ارسال آزمایشی ناموفق بود: ${(e as Error).message}`); }
  }
}
