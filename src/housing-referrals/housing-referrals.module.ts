import { Module } from '@nestjs/common';
import { HousingReferralsController } from './housing-referrals.controller';
import { HousingReferralsService } from './housing-referrals.service';
@Module({ controllers: [HousingReferralsController], providers: [HousingReferralsService], exports: [HousingReferralsService] })
export class HousingReferralsModule {}
