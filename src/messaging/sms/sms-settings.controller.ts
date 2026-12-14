import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../../common/auth-user';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { SmsSettingsService } from './sms-settings.service';

@Controller('system/sms-settings')
@Roles(Role.SENIOR_ADMIN)
export class SmsSettingsController {
  constructor(private settings: SmsSettingsService) {}
  @Get() get() { return this.settings.get(); }
  @Put() update(@CurrentUser() user: AuthUser, @Body() body: any) { return this.settings.update(user, body); }
  @Post('test') @HttpCode(200)
  test(@Body() body: { to: string }) { return this.settings.sendTest(String(body.to ?? '')); }
}
