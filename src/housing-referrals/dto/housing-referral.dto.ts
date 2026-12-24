import { HousingReferralKind } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PlaceDto } from '../../students/dto/student.dto';

export class CreateHousingReferralDto {
  @IsUUID() studentId: string;
  @IsUUID() dormitoryId: string;
  @IsEnum(HousingReferralKind) kind: HousingReferralKind;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CompleteHousingReferralDto extends PlaceDto {}
