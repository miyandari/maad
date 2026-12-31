import { DegreeLevel, Gender, HousingWaitlistPriority, HousingWaitlistStatus } from '@prisma/client';
import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { IsNationalId } from '../common/national-id';
import { MOBILE_RE } from '../common/phone';
import { Matches } from 'class-validator';
import { PaginationDto } from '../common/pagination.dto';

export class CreateWaitlistDto {
  @IsNationalId() nationalId: string;
  @IsString() @IsNotEmpty() @MaxLength(80) firstName: string;
  @IsString() @IsNotEmpty() @MaxLength(80) lastName: string;
  @IsOptional() @IsString() @MaxLength(80) firstNameEn?: string;
  @IsOptional() @IsString() @MaxLength(80) lastNameEn?: string;
  @IsOptional() @IsString() @MaxLength(32) studentNumber?: string;
  @Matches(MOBILE_RE) phone: string;
  @IsEnum(Gender) gender: Gender;
  @IsOptional() @IsString() @MaxLength(200) major?: string;
  @IsOptional() @IsEnum(DegreeLevel) degree?: DegreeLevel;
  @IsOptional() @IsEnum(HousingWaitlistPriority) priority?: HousingWaitlistPriority;
  @IsOptional() @IsNumber() @Min(0) score?: number;
  @IsOptional() @IsString() @MaxLength(200) referrerName?: string;
  @IsOptional() @IsString() @MaxLength(200) referrerTitle?: string;
  @IsOptional() @IsString() @MaxLength(30) referrerPhone?: string;
  @IsOptional() @IsString() @MaxLength(4000) reason?: string;
  @IsOptional() @IsString() @MaxLength(4000) managerNote?: string;
}
export class UpdateWaitlistDto extends PartialType(CreateWaitlistDto) {}
export class ListWaitlistDto extends PaginationDto {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsEnum(Gender) gender?: Gender;
  @IsOptional() @IsEnum(DegreeLevel) degree?: DegreeLevel;
  @IsOptional() @IsEnum(HousingWaitlistPriority) priority?: HousingWaitlistPriority;
  @IsOptional() @IsEnum(HousingWaitlistStatus) status?: HousingWaitlistStatus;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) minScore?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxScore?: number;
  @IsOptional() @IsIn(['yes', 'no']) referrer?: string;
  @IsOptional() @IsIn(['priority', 'score', 'date']) sort?: string;
}
export class WaitlistContactDto {
  @IsIn(['WAITING', 'CONTACTED', 'AWAITING_VISIT', 'NO_ANSWER', 'WITHDRAWN'])
  outcome: HousingWaitlistStatus;
  @IsString() @IsNotEmpty() @MaxLength(4000) note: string;
}
export class WaitlistIssueDto {
  @IsUUID() dormitoryId: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
