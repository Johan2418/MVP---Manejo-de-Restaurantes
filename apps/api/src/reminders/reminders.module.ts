import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { RemindersService } from './reminders.service';

@Module({
  imports: [BullModule.registerQueue({ name: 'reminders' })],
  providers: [RemindersService],
  exports: [RemindersService],
})
export class RemindersModule {}
