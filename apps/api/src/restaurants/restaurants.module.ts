import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { RestaurantsController } from './restaurants.controller';
import { RestaurantsService } from './restaurants.service';
import { TenantsController } from './tenants.controller';

@Module({
  imports: [AuditModule, ReservationsModule],
  controllers: [RestaurantsController, TenantsController],
  providers: [RestaurantsService],
})
export class RestaurantsModule {}
