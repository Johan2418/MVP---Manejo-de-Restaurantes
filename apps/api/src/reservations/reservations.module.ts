import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { AuditModule } from '../audit/audit.module';
import { IdempotencyService } from '../common/idempotency.service';
import { DomainEventsModule } from '../domain-events/domain-events.module';
import { TablesModule } from '../tables/tables.module';
import { AvailabilityController } from './availability.controller';
import { PublicBookingController } from './public-booking.controller';
import {
  PUBLIC_BOOKING_REDIS_CLIENT,
  PublicBookingRateLimitService,
} from './public-booking-rate-limit.service';
import { PublicBookingService } from './public-booking.service';
import { ReservationApplicationService } from './reservation-application.service';
import { ReservationPolicyService } from './reservation-policy.service';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';

@Module({
  imports: [AuditModule, TablesModule, DomainEventsModule],
  controllers: [
    ReservationsController,
    AvailabilityController,
    PublicBookingController,
  ],
  providers: [
    ReservationsService,
    ReservationPolicyService,
    ReservationApplicationService,
    PublicBookingService,
    {
      provide: PUBLIC_BOOKING_REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis(config.getOrThrow<string>('REDIS_URL'), {
          maxRetriesPerRequest: 1,
        }),
    },
    PublicBookingRateLimitService,
    IdempotencyService,
  ],
  exports: [
    ReservationsService,
    ReservationApplicationService,
    ReservationPolicyService,
  ],
})
export class ReservationsModule {}
