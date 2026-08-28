import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PrismaModule } from '../prisma/prisma.module';
import { OutboxController } from './outbox.controller';
import { OutboxOperationsService } from './outbox-operations.service';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [OutboxController],
  providers: [OutboxOperationsService],
  exports: [OutboxOperationsService],
})
export class OutboxModule {}
