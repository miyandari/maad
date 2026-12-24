import { Module } from '@nestjs/common';
import { GuestVisitsController } from './guest-visits.controller';
import { GuestVisitsService } from './guest-visits.service';
@Module({ controllers: [GuestVisitsController], providers: [GuestVisitsService] })
export class GuestVisitsModule {}
