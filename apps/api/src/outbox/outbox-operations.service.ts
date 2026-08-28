import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class OutboxOperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async metrics() {
    const [pending, retry, dlq, oldestRetry] = await Promise.all([
      this.prisma.outboxEvent.count({
        where: { status: { in: ['QUEUED', 'PROCESSING'] } },
      }),
      this.prisma.outboxEvent.count({ where: { status: 'RETRY' } }),
      this.prisma.outboxEvent.count({ where: { status: 'DLQ' } }),
      this.prisma.outboxEvent.findFirst({
        where: { status: 'RETRY' },
        orderBy: { availableAt: 'asc' },
        select: { availableAt: true },
      }),
    ]);
    return {
      pending,
      retry,
      dlq,
      oldestRetryAt: oldestRetry?.availableAt.toISOString() ?? null,
    };
  }

  async replayDlq(input: {
    tenantId: string;
    eventId: string;
    actorUserId: string;
  }) {
    return this.prisma.$transaction(async (transaction) => {
      const event = await transaction.outboxEvent.findFirst({
        where: {
          eventId: input.eventId,
          tenantId: input.tenantId,
          status: 'DLQ',
        },
      });
      if (!event) throw new NotFoundException('DLQ outbox event not found');

      const claimed = await transaction.outboxEvent.updateMany({
        where: { id: event.id, status: 'DLQ' },
        data: {
          status: 'QUEUED',
          attempts: 0,
          availableAt: new Date(),
          processedAt: null,
          processingToken: null,
          lastError: null,
        },
      });
      if (claimed.count !== 1) {
        throw new NotFoundException('DLQ outbox event not found');
      }
      const replayed = await transaction.outboxEvent.findUniqueOrThrow({
        where: { id: event.id },
      });
      await this.audit.record(
        {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          action: 'outbox.dlq.replayed',
          targetType: 'OutboxEvent',
          targetId: replayed.id,
          metadata: { status: 'replayed' },
        },
        transaction,
      );
      return replayed;
    });
  }
}
