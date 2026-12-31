import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Role } from '@prisma/client';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CheckoutDto, CreateStudentDto, ListStudentsDto, LookupStudentDto, PlaceDto, StudentLeaveDto, UpdateStudentDto } from './dto/student.dto';
import { StudentsService } from './students.service';

const uuid = new ParseUUIDPipe();
const WRITERS = [Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR];
const READERS = [Role.SENIOR_ADMIN, Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR, Role.ATTENDANT];
const HOUSING_OVERVIEW_READERS = [Role.SENIOR_ADMIN, Role.SYSTEM_MANAGER, Role.DORM_SUPERVISOR];

@Controller()
export class StudentsController {
  constructor(private svc: StudentsService) {}

  @Post('students') @Roles(...WRITERS)
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateStudentDto) { return this.svc.create(u, dto); }

  @Get('students/directory-lookup') @Roles(...WRITERS)
  directoryLookup(@CurrentUser() u: AuthUser, @Query('nationalId') nationalId: string) {
    if (!nationalId) throw new BadRequestException('nationalId is required');
    return this.svc.directoryLookup(u, nationalId);
  }

  @Get('students/directory-template') @Roles(Role.SENIOR_ADMIN)
  async directoryTemplate(@Res() res: Response) {
    const file = await this.svc.directoryTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=mad-student-directory-template.xlsx');
    res.send(file);
  }

  @Post('students/directory-import') @Roles(Role.SENIOR_ADMIN)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  importDirectory(@CurrentUser() u: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Please select an Excel or CSV file');
    return this.svc.importDirectory(u, file.buffer, file.originalname);
  }

  @Get('students/residents-export') @Roles(...HOUSING_OVERVIEW_READERS)
  async exportResidents(@CurrentUser() u: AuthUser, @Query('q') q: string, @Query('dormitoryId') dormitoryId: string, @Query('format') format: string, @Res() res: Response) {
    const file = await this.svc.exportResidents(u, q, dormitoryId, format === 'xlsx' ? 'xlsx' : 'csv');
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename=mad-residents-${new Date().toISOString().slice(0,10)}.${file.extension}`);
    res.send(file.buffer);
  }

  @Post('students/english-names/batch') @Roles(Role.SYSTEM_MANAGER)
  startEnglishNamesBatch(@CurrentUser() u: AuthUser) {
    return this.svc.startEnglishNamesBatch(u);
  }

  @Get('students/english-names/batch/:jobId') @Roles(Role.SYSTEM_MANAGER)
  englishNamesBatchStatus(@CurrentUser() u: AuthUser, @Param('jobId') jobId: string) {
    return this.svc.englishNamesBatchStatus(u, jobId);
  }
  @Get('students/lookup') @Roles(...WRITERS)
  lookup(@CurrentUser() u: AuthUser, @Query() q: LookupStudentDto) { return this.svc.lookup(u, q.nationalId); }

  @Get('students/residents-overview') @Roles(...HOUSING_OVERVIEW_READERS)
  residentsOverview(@CurrentUser() u: AuthUser, @Query('q') q?: string) { return this.svc.residentsOverview(u, q); }

  @Get('students') @Roles(...READERS)
  list(@CurrentUser() u: AuthUser, @Query() q: ListStudentsDto) { return this.svc.list(u, q); }

  @Get('students/:id') @Roles(...READERS)
  get(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.svc.get(u, id); }

  @Patch('students/:id') @Roles(...WRITERS)
  update(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: UpdateStudentDto) { return this.svc.update(u, id, dto); }

  @Post('students/:id/assign') @Roles(...WRITERS)
  assign(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: PlaceDto) { return this.svc.assign(u, id, dto); }

  @Post('students/:id/move') @Roles(...WRITERS)
  move(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: PlaceDto) { return this.svc.move(u, id, dto); }

  @Post('students/:id/checkout') @Roles(...WRITERS)
  checkout(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: CheckoutDto) { return this.svc.checkout(u, id, dto.note); }

  @Post('students/:id/leave') @Roles(...WRITERS)
  startLeave(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string, @Body() dto: StudentLeaveDto) { return this.svc.startLeave(u, id, dto); }

  @Post('students/:id/return') @Roles(...WRITERS)
  endLeave(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.svc.endLeave(u, id); }

  @Get('rooms/:id/residents') @Roles(...READERS)
  residents(@CurrentUser() u: AuthUser, @Param('id', uuid) id: string) { return this.svc.roomResidents(u, id); }
}
