import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateGuestVisitDto, ListGuestVisitsDto } from './dto/guest-visit.dto';
import { GuestVisitsService } from './guest-visits.service';

@Controller('guest-visits')
export class GuestVisitsController {
  constructor(private svc: GuestVisitsService) {}
  @Post() @Roles(Role.SYSTEM_MANAGER)
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateGuestVisitDto) { return this.svc.create(u, dto); }
  @Get() @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  list(@CurrentUser() u: AuthUser, @Query() q: ListGuestVisitsDto) { return this.svc.list(u, q); }
}
