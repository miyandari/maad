import { Module } from '@nestjs/common';
import { StudentsModule } from '../students/students.module';
import { HousingReferralsModule } from '../housing-referrals/housing-referrals.module';
import { HousingWaitlistController } from './housing-waitlist.controller';
import { HousingWaitlistService } from './housing-waitlist.service';

@Module({
  imports: [StudentsModule, HousingReferralsModule],
  controllers: [HousingWaitlistController],
  providers: [HousingWaitlistService],
})
export class HousingWaitlistModule {}
