import { GuestRelation } from '@prisma/client';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PaginationDto } from '../../common/pagination.dto';

export class CreateGuestVisitDto {
  @IsUUID() studentId: string;
  @IsEnum(GuestRelation) relation: GuestRelation;
  @IsString() @MaxLength(80) guestFirstName: string;
  @IsString() @MaxLength(100) guestLastName: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(20) nationalId?: string;
  @IsDateString() visitAt: string;
  @IsInt() @Min(1) @Max(365) durationDays: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ListGuestVisitsDto extends PaginationDto {
  @IsOptional() @IsUUID() dormitoryId?: string;
  @IsOptional() @IsUUID() studentId?: string;
}
