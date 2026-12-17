import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../../common/auth-user';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { SmsSettingsService } from './sms-settings.service';

@Controller('system/sms-settings')
export class SmsSettingsController {
  constructor(private settings: SmsSettingsService) {}

  @Get() @Roles(Role.SENIOR_ADMIN)
  get(@CurrentUser() user: AuthUser) { return this.settings.get(user); }

  @Put() @Roles(Role.SENIOR_ADMIN)
  update(@CurrentUser() user: AuthUser, @Body() body: any) { return this.settings.update(user, body); }

  @Post('test') @HttpCode(200) @Roles(Role.SENIOR_ADMIN)
  test(@CurrentUser() user: AuthUser, @Body() body: { to: string }) { return this.settings.sendTest(user, String(body.to ?? '')); }

  @Get('platform') @Roles(Role.SUPER_ADMIN)
  getPlatform() { return this.settings.getPlatform(); }

  @Put('platform') @Roles(Role.SUPER_ADMIN)
  updatePlatform(@CurrentUser() user: AuthUser, @Body() body: any) { return this.settings.updatePlatform(user, body); }

  @Post('platform/send-credentials') @HttpCode(200) @Roles(Role.SUPER_ADMIN)
  sendCredentials(@CurrentUser() user: AuthUser, @Body() body: { to: string; username: string; password: string }) { return this.settings.sendPlatformMessage(user, String(body.to ?? ''), String(body.username ?? ''), String(body.password ?? '')); }

  @Post('platform/test') @HttpCode(200) @Roles(Role.SUPER_ADMIN)
  testPlatform(@Body() body: { to: string }) { return this.settings.sendPlatformTest(String(body.to ?? '')); }
}
