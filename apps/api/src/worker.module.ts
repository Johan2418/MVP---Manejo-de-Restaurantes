import { Module } from '@nestjs/common';
import { AppModule } from './app.module';
import { ChannelsModule } from './channels/channels.module';
import { DomainEventsModule } from './domain-events/domain-events.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { CalendarSyncProcessor } from './integrations/calendar/calendar-sync.processor';
import { ReminderOutboxReconcilerService } from './reminders/reminder-outbox-reconciler.service';
import { RemindersModule } from './reminders/reminders.module';
import { RemindersProcessor } from './reminders/reminders.processor';
import { ReservationsModule } from './reservations/reservations.module';
import { WorkerHeartbeatService } from './outbox/worker-heartbeat.service';

@Module({
  imports: [
    AppModule,
    RemindersModule,
    ChannelsModule,
    DomainEventsModule,
    IntegrationsModule,
    ReservationsModule,
  ],
  providers: [
    ReminderOutboxReconcilerService,
    RemindersProcessor,
    CalendarSyncProcessor,
    WorkerHeartbeatService,
  ],
})
export class WorkerModule {}
