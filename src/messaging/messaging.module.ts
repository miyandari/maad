import { Global, Module } from '@nestjs/common';
import { MessagingController } from './messaging.controller';
import { MessagingService } from './messaging.service';
import { SmsWorker } from './sms-worker.service';
import { ISmsProvider, LogSmsProvider, SMS_PROVIDER } from './sms/sms-provider';
import { SmsSettingsController } from './sms/sms-settings.controller';
import { SmsSettingsService } from './sms/sms-settings.service';
import { SmsLineProvider } from './sms/smsline.provider';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Selects the configured SMS provider at runtime.
 * SMSLine is used only when it is enabled in the global SMS settings;
 * otherwise messages are handled by the log provider.
 */
class RuntimeSmsProvider implements ISmsProvider {
  readonly name = 'smsline';

  private readonly log = new LogSmsProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly line: SmsLineProvider,
  ) {}

  private async active(): Promise<boolean> {
    const row = await this.prisma.smsGatewaySetting.findUnique({
      where: { id: 'global' },
      select: { enabled: true, provider: true },
    });

    return Boolean(row?.enabled && row.provider === 'smsline');
  }

  async send(to: string, text: string) {
    if (await this.active()) {
      return this.line.send(to, text);
    }

    return this.log.send(to, text);
  }

  async sendTemplate(to: string, template: string, tokens: string[]) {
    if (await this.active()) {
      return this.line.sendTemplate(to, template, tokens);
    }

    return this.log.sendTemplate(to, template, tokens);
  }

  async getStatus(ids: string[]) {
    if (await this.active()) {
      return this.line.getStatus(ids);
    }

    return this.log.getStatus(ids);
  }

  async getBalance() {
    if (await this.active()) {
      return this.line.getBalance();
    }

    return this.log.getBalance();
  }
}

@Global()
@Module({
  controllers: [MessagingController, SmsSettingsController],
  providers: [
    SmsSettingsService,
    SmsLineProvider,
    {
      provide: SMS_PROVIDER,
      inject: [PrismaService, SmsLineProvider],
      useFactory: (
        prisma: PrismaService,
        line: SmsLineProvider,
      ): ISmsProvider => new RuntimeSmsProvider(prisma, line),
    },
    MessagingService,
    SmsWorker,
  ],
  exports: [SmsWorker, SMS_PROVIDER, SmsSettingsService],
})
export class MessagingModule {}
