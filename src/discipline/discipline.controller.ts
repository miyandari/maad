import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateDisciplineReportDto, ResolveDisciplineReportDto, ReferDisciplineReportDto } from './dto/discipline.dto';
import { DisciplineService } from './discipline.service';
const uuid = new ParseUUIDPipe();
@Controller('discipline-reports')
export class DisciplineController {
  constructor(private svc: DisciplineService) {}
  @Post() @Roles(Role.DORM_SUPERVISOR, Role.SYSTEM_MANAGER)
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateDisciplineReportDto) { return this.svc.create(u, dto); }
  @Get() @Roles(Role.DORM_SUPERVISOR, Role.SYSTEM_MANAGER, Role.SENIOR_ADMIN)
  list(@CurrentUser() u: AuthUser, @Query('studentId') studentId?: string) { return this.svc.list(u, studentId); }
  @Post(':id/refer') @Roles(Role.DORM_SUPERVISOR)
  refer(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ReferDisciplineReportDto) { return this.svc.refer(u, id, dto.note); }
  @Post(':id/committee') @Roles(Role.SYSTEM_MANAGER)
  referToCommittee(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ReferDisciplineReportDto) { return this.svc.referToCommittee(u, id, dto.note); }
  @Patch(':id/resolve') @Roles(Role.SYSTEM_MANAGER)
  resolve(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ResolveDisciplineReportDto) { return this.svc.resolve(u, id, dto); }
}
