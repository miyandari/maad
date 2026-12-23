import { Type } from 'class-transformer';
import { BatchStatus, ResidencyStatus, Role, StudentWorkPost } from '@prisma/client';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateNested,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PaginationDto } from '../../common/pagination.dto';

export class AudienceDto {
  /** STAFF = employees below the sender; RESIDENTS = students (supervisor / attendant); COUNCIL = student council representatives (system manager / supervisor). */
  @IsIn(['STAFF', 'RESIDENTS', 'COUNCIL']) type: 'STAFF' | 'RESIDENTS' | 'COUNCIL';
  /** Pick individual employees / students instead of the whole group (still limited to the filters and the sender's scope). */
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) userIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) studentIds?: string[];
  /** Only attendants with a student-work contract (کار دانشجویی). */
  @IsOptional() @IsBoolean() studentWorkersOnly?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) dormitoryIds?: string[];
  @IsOptional() @IsArray() @IsEnum(Role, { each: true }) roles?: Role[];
  /** Student-work posts (applies to attendants with a student-work contract). */
  @IsOptional() @IsArray() @IsEnum(StudentWorkPost, { each: true }) workerPosts?: StudentWorkPost[];
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsUUID('all', { each: true }) buildingIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) roomIds?: string[];
  @IsOptional() @IsArray() @IsEnum(ResidencyStatus, { each: true }) residencyStatuses?: ResidencyStatus[];
}

export class SendMessageDto {
  @IsBoolean() inApp: boolean;
  @IsBoolean() sms: boolean;
  /** Supports {{firstName}} {{lastName}} {{fullName}} {{dormitoryName}} {{date}}. */
  @IsOptional() @IsString() @MaxLength(1000) body?: string;
  @IsOptional() @IsUUID() templateId?: string;
  @ValidateNested() @Type(() => AudienceDto) audience: AudienceDto;
  /** Future time = scheduled send. */
  @IsOptional() @IsDateString() scheduledAt?: string;
  /** Send even if the SMS credit looks too low. */
  @IsOptional() @IsBoolean() force?: boolean;
}

export class CreateMessageTemplateDto {
  @IsString() @IsNotEmpty() @MaxLength(100) name: string;
  @IsString() @IsNotEmpty() @MaxLength(1000) body: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
}

export class UpdateMessageTemplateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) name?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(1000) body?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
}

export class ListBatchesDto extends PaginationDto {
  @IsOptional() @IsEnum(BatchStatus) status?: BatchStatus;
}

export class ListInboxDto extends PaginationDto {
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() unreadOnly?: boolean;
}

export class BoardQueryDto {
  @IsUUID() dormitoryId: string;
}
