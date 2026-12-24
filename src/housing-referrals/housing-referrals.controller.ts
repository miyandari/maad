import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CompleteHousingReferralDto, CreateHousingReferralDto } from './dto/housing-referral.dto';
import { HousingReferralsService } from './housing-referrals.service';
const uuid = new ParseUUIDPipe();
@Controller('housing-referrals')
export class HousingReferralsController {
  constructor(private svc: HousingReferralsService) {}
  @Post() @Roles(Role.SYSTEM_MANAGER)
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateHousingReferralDto) { return this.svc.create(u, dto); }
  @Get() @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  list(@CurrentUser() u: AuthUser) { return this.svc.list(u); }
  @Post(':id/complete') @Roles(Role.DORM_SUPERVISOR)
  complete(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: CompleteHousingReferralDto) { return this.svc.complete(u, id, dto); }
  @Post(':id/cancel') @Roles(Role.SYSTEM_MANAGER)
  cancel(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.svc.cancel(u, id); }
}
