import { Injectable } from '@nestjs/common';
import { ISmsProvider, DeliveryState } from './sms-provider';
import { SmsSettingsService } from './sms-settings.service';

@Injectable()
export class SmsLineProvider implements ISmsProvider {
  readonly name = 'smsline';
  constructor(private settings: SmsSettingsService) {}
  async send(to: string, text: string) {
    const cfg = await this.settings.runtime();
    if (!cfg) throw new Error('SMSLINE_NOT_CONFIGURED');
    const response = await fetch(`${cfg.baseUrl}/api/SendSMS/SendSMS`, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ username: cfg.username, password: cfg.apiKey, to, from: cfg.senderNumber, text, isflash: false }),
      signal: AbortSignal.timeout(15000),
    });
    const result: any = await response.json().catch(() => null);
    if (!response.ok || Number(result?.RetStatus) !== 1) {
      const code = result?.RetStatus ?? response.status;
      throw new Error(`SMSLINE_SEND_FAILED_${code}`);
    }
    if (result?.Value == null) throw new Error('SMSLINE_NO_MESSAGE_ID');
    return { messageId: String(result.Value) };
  }
  async sendTemplate(to: string, _template: string, tokens: string[]) {
    return this.send(to, tokens.join(' '));
  }
  async getStatus(ids: string[]) {
    // The SMSLine status API documentation has not yet been supplied; never mark messages delivered without evidence.
    return Object.fromEntries(ids.map((id) => [id, 'PENDING' as DeliveryState]));
  }
  async getBalance() { return null; }
}
