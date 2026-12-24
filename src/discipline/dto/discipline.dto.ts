import { DisciplineNoticeType, DisciplineType } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateDisciplineReportDto {
  @IsUUID() studentId: string;
  @IsEnum(DisciplineType) type: DisciplineType;
  @IsEnum(DisciplineNoticeType) noticeType: DisciplineNoticeType;
  @IsString() @MinLength(3) @MaxLength(3000) description: string;
}

export class ResolveDisciplineReportDto {
  @IsString() @MinLength(2) @MaxLength(2000) decision: string;
}

export class ReferDisciplineReportDto {
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
