import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../../common/auth-user';
import { AuditService } from '../../audit/audit.service';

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

  async runtime() {
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    if (!row || !row.enabled || row.provider !== 'smsline') return null;
    const apiKey = this.decrypt(row.apiKeyEncrypted);
    if (!row.username || !apiKey || !row.senderNumber) throw new Error('SMS gateway settings are incomplete');
    return { username: row.username, apiKey, senderNumber: row.senderNumber, baseUrl: row.baseUrl || DEFAULT_URL };
  }

  async get() {
    const row = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    return {
      provider: row?.provider ?? 'log', enabled: row?.enabled ?? false,
      username: row?.username ?? '', senderNumber: row?.senderNumber ?? '9999178159',
      baseUrl: row?.baseUrl ?? DEFAULT_URL, hasApiKey: !!row?.apiKeyEncrypted,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async update(actor: AuthUser, dto: any) {
    const provider = String(dto.provider ?? 'smsline').toLowerCase();
    if (!['smsline', 'log'].includes(provider)) throw new BadRequestException('ارائه‌دهنده انتخاب‌شده پشتیبانی نمی‌شود.');
    const username = String(dto.username ?? '').trim();
    const senderNumber = String(dto.senderNumber ?? '').trim();
    const baseUrl = String(dto.baseUrl ?? DEFAULT_URL).trim().replace(/\/+$/, '');
    if (provider === 'smsline' && (!username || !senderNumber)) throw new BadRequestException('نام کاربری و شماره خط الزامی است.');
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(baseUrl)) throw new BadRequestException('آدرس وب‌سرویس باید HTTPS معتبر باشد.');
    const old = await this.prisma.smsGatewaySetting.findUnique({ where: { id: 'global' } });
    const apiKey = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    if (provider === 'smsline' && !apiKey && !old?.apiKeyEncrypted) throw new BadRequestException('برای اتصال اولیه، API Key الزامی است.');
    const row = await this.prisma.smsGatewaySetting.upsert({
      where: { id: 'global' },
      create: { id: 'global', provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, apiKeyEncrypted: apiKey ? this.encrypt(apiKey) : null, updatedById: actor.id },
      update: { provider, username, senderNumber, baseUrl, enabled: !!dto.enabled, ...(apiKey ? { apiKeyEncrypted: this.encrypt(apiKey) } : {}), updatedById: actor.id },
    });
    await this.audit.log({ actor, action: 'sms.settings.update', entity: 'SmsGatewaySetting', entityId: 'global', meta: { provider, enabled: row.enabled, senderNumber } });
    return this.get();
  }

  async sendTest(to: string) {
    const cfg = await this.runtime();
    if (!cfg) throw new BadRequestException('تنظیمات پیامک فعال یا کامل نیست.');
    if (!/^09\d{9}$/.test(to)) throw new BadRequestException('شماره مقصد معتبر نیست.');
    const response = await fetch(`${cfg.baseUrl}/api/SendSMS/SendSMS`, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ username: cfg.username, password: cfg.apiKey, to, from: cfg.senderNumber, text: 'پیامک آزمایشی سامانه ماد', isflash: false }),
      signal: AbortSignal.timeout(15000),
    });
    const result: any = await response.json().catch(() => null);
    if (!response.ok || Number(result?.RetStatus) !== 1) throw new BadRequestException(`ارسال آزمایشی ناموفق بود (کد ${result?.RetStatus ?? response.status}).`);
    return { ok: true, messageId: String(result.Value ?? ''), message: 'درخواست ارسال آزمایشی با موفقیت ثبت شد.' };
  }
}
