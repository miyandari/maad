import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { DecisionDto } from '../common/decision.dto';
import { CheckInDto, CheckOutDto, ClosePresenceDto, ReplaceShiftDto, ReplaceShiftSegmentDto, UpdateShiftDto, ResetShiftRangeDto, CreateHolidaysDto, CreateLeaveDto, CreateShiftDto, GenerateShiftsDto, ListHolidaysDto, ListLeavesDto, ListPresenceDto, ListShiftsDto, ShiftSettingsDto, ListShiftOperationsDto, DecideOvertimeDto, SetMonthlyTargetDto, ResolveShiftIncidentDto, ManualPresenceDto, CorrectPresenceDto } from './dto/staff.dto';
import { LeavesService } from './leaves.service';
import { PresenceService } from './presence.service';
import { ShiftsService } from './shifts.service';
import { ShiftOperationsService } from './shift-operations.service';

const uuid = new ParseUUIDPipe();
const FLOOR_STAFF = [Role.ATTENDANT, Role.SERVICE_STAFF, Role.DORM_SUPERVISOR];
const PRESENCE_ROLES = [...FLOOR_STAFF, Role.PSYCHOLOGIST];

@Controller()
export class StaffController {
  constructor(private shifts: ShiftsService, private presence: PresenceService, private leaves: LeavesService, private shiftOps: ShiftOperationsService) {}

  // ---- shifts ----
  @Post('shifts') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  createShift(@CurrentUser() u: AuthUser, @Body() dto: CreateShiftDto) { return this.shifts.create(u, dto); }

  @Get('shifts') @Roles(Role.SENIOR_ADMIN, Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR, Role.ATTENDANT)
  listShifts(@CurrentUser() u: AuthUser, @Query() q: ListShiftsDto) { return this.shifts.list(u, q); }

  @Post('shifts/generate') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  generateShifts(@CurrentUser() u: AuthUser, @Body() dto: GenerateShiftsDto) { return this.shifts.generate(u, dto); }

  @Get('shifts/settings') @Roles(Role.SYSTEM_MANAGER, Role.SENIOR_ADMIN, Role.DORM_SUPERVISOR, Role.ATTENDANT)
  shiftSettings(@CurrentUser() u: AuthUser) { return this.shifts.getSettings(u); }

  @Put('shifts/settings') @Roles(Role.SYSTEM_MANAGER)
  saveShiftSettings(@CurrentUser() u: AuthUser, @Body() dto: ShiftSettingsDto) { return this.shifts.saveSettings(u, dto); }

  @Get('shifts/holidays') @Roles(Role.SYSTEM_MANAGER, Role.SENIOR_ADMIN, Role.DORM_SUPERVISOR, Role.ATTENDANT)
  holidays(@CurrentUser() u: AuthUser, @Query() q: ListHolidaysDto) { return this.shifts.listHolidays(u, q); }

  @Post('shifts/holidays') @Roles(Role.SYSTEM_MANAGER)
  addHolidays(@CurrentUser() u: AuthUser, @Body() dto: CreateHolidaysDto) { return this.shifts.addHolidays(u, dto); }

  @Delete('shifts/holidays/:id') @Roles(Role.SYSTEM_MANAGER)
  deleteHoliday(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.shifts.deleteHoliday(u, id); }

  @Put('shifts/:id') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  updateShift(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: UpdateShiftDto) { return this.shifts.update(u, id, dto); }

  @Post('shifts/reset-range') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  resetShiftRange(@CurrentUser() u: AuthUser, @Body() dto: ResetShiftRangeDto) { return this.shifts.resetRange(u, dto); }

  @Post('shifts/:id/replace-segment') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  replaceShiftSegment(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ReplaceShiftSegmentDto) { return this.shifts.replaceSegment(u, id, dto); }

  @Post('shifts/:id/replace') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  replaceShift(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ReplaceShiftDto) { return this.shifts.replace(u, id, dto); }

  @Post('shifts/:id/cancel') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  cancelShift(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.shifts.cancel(u, id); }

  // ---- shift work settlement, overtime and incidents ----
  @Get('shifts/overtime') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  overtime(@CurrentUser() u: AuthUser, @Query() q: ListShiftOperationsDto) { return this.shiftOps.overtime(u, q); }

  @Post('shifts/overtime/:id/decision') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  decideOvertime(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: DecideOvertimeDto) { return this.shiftOps.decideOvertime(u, id, dto); }

  @Post('shifts/monthly-target') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  setMonthlyTarget(@CurrentUser() u: AuthUser, @Body() dto: SetMonthlyTargetDto) { return this.shiftOps.setMonthlyTarget(u, dto); }

  @Get('shifts/incidents') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  shiftIncidents(@CurrentUser() u: AuthUser, @Query() q: ListShiftOperationsDto) { return this.shiftOps.incidents(u, q); }

  @Post('shifts/incidents/:id/resolve') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  resolveShiftIncident(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ResolveShiftIncidentDto) { return this.shiftOps.resolveIncident(u, id, dto); }

  // ---- presence ----
  @Post('presence/manual') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  manualPresence(@CurrentUser() u: AuthUser, @Body() dto: ManualPresenceDto) { return this.presence.manualRecord(u, dto); }

  @Put('presence/:id/correction') @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  correctPresence(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: CorrectPresenceDto) { return this.presence.correct(u, id, dto); }

  @Post('presence/check-in') @Roles(...PRESENCE_ROLES)
  checkIn(@CurrentUser() u: AuthUser, @Body() dto: CheckInDto) { return this.presence.checkIn(u, dto); }

  @Post('presence/check-out') @HttpCode(200) @Roles(...PRESENCE_ROLES)
  checkOut(@CurrentUser() u: AuthUser, @Body() dto: CheckOutDto) { return this.presence.checkOut(u, dto.qrToken, dto.clientTime, dto.handoverNote, dto.location); }

  @Post('presence/:id/close') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  closePresence(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: ClosePresenceDto) { return this.presence.closeOpen(u, id, dto); }

  @Get('presence/me') @Roles(...PRESENCE_ROLES)
  myPresence(@CurrentUser() u: AuthUser) { return this.presence.current(u); }

  @Get('presence') @Roles(Role.SENIOR_ADMIN, Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR, Role.COUNSELING, Role.PSYCHOLOGIST)
  listPresence(@CurrentUser() u: AuthUser, @Query() q: ListPresenceDto) { return this.presence.list(u, q); }

  // ---- leave ----
  @Post('leaves') @Roles(...FLOOR_STAFF)
  createLeave(@CurrentUser() u: AuthUser, @Body() dto: CreateLeaveDto) { return this.leaves.create(u, dto); }

  @Get('leaves') @Roles(Role.SENIOR_ADMIN, Role.SYSTEM_MANAGER, ...FLOOR_STAFF)
  listLeaves(@CurrentUser() u: AuthUser, @Query() q: ListLeavesDto) { return this.leaves.list(u, q); }

  @Post('leaves/:id/decision') @HttpCode(200) @Roles(Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR)
  decide(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: DecisionDto) {
    return this.leaves.decide(u, id, dto.approve, dto.note);
  }

  @Post('leaves/:id/cancel') @HttpCode(200) @Roles(...FLOOR_STAFF)
  cancelLeave(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.leaves.cancel(u, id); }
}
