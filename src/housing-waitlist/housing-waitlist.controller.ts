import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateWaitlistDto, ListWaitlistDto, UpdateWaitlistDto, WaitlistContactDto, WaitlistIssueDto } from './housing-waitlist.dto';
import { HousingWaitlistService } from './housing-waitlist.service';

@Controller('housing-waitlist')
@Roles(Role.SYSTEM_MANAGER)
export class HousingWaitlistController {
  constructor(private svc: HousingWaitlistService) {}
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: ListWaitlistDto) { return this.svc.list(u, q); }
  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateWaitlistDto) { return this.svc.create(u, dto); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.get(u, id); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWaitlistDto) { return this.svc.update(u, id, dto); }
  @Post(':id/contacts') contact(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WaitlistContactDto) { return this.svc.contact(u, id, dto); }
  @Post(':id/issue') issue(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WaitlistIssueDto) { return this.svc.issue(u, id, dto); }
}
