import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  REMINDER_OUTBOX_TERMINAL_STATUSES,
  REMINDER_OUTBOX_MAX_ATTEMPTS,
  REMINDER_OUTBOX_MAX_RETRY_DELAY_MS,
  REMINDER_RECONCILE_EVENT,
} from './reminder-outbox.constants';
import { RemindersService } from './reminders.service';

export { REMINDER_RECONCILE_EVENT } from './reminder-outbox.constants';

type ClaimedReminderEvent = {
  id: string;
  eventId: string;
  aggregateId: string;
  version: number;
  attempts: number;
  processingToken: string;
};

export const REMINDER_RECONCILER_HOOKS = Symbol('REMINDER_RECONCILER_HOOKS');

export interface ReminderOutboxReconcilerHooks {
  afterClaim?(event: Readonly<ClaimedReminderEvent>): Promise<void>;
}

const POLL_INTERVAL_MS = 1_000;
const PROCESSING_LEASE_MS = 30_000;

@Injectable()
export class ReminderOutboxReconcilerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ReminderOutboxReconcilerService.name);
  private pollTimer?: NodeJS.Timeout;
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reminders: RemindersService,
    @Optional()
    @Inject(REMINDER_RECONCILER_HOOKS)
    private readonly hooks: ReminderOutboxReconcilerHooks = {},
  ) {}

  onModuleInit(): void {
    this.pollTimer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.pollTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  async processAvailable(limit = 25, now = new Date()): Promise<number> {
    let processed = 0;
    while (processed < limit) {
      const event = await this.claimNext(now);
      if (!event) return processed;
      await this.hooks.afterClaim?.(event);
      await this.reconcile(event, now);
      processed += 1;
    }
    return processed;
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      while ((await this.processAvailable()) > 0) {
        // Drain all currently available reminder events before the next tick.
      }
    } catch (error) {
      this.logger.error(
        `Reminder reconciliation failed: ${(error as Error).message}`,
      );
    } finally {
      this.polling = false;
    }
  }

  private async claimNext(now: Date): Promise<ClaimedReminderEvent | null> {
    const leaseUntil = new Date(now.getTime() + PROCESSING_LEASE_MS);
    const processingToken = randomUUID();
    const rows = await this.prisma.$queryRaw<ClaimedReminderEvent[]>(Prisma.sql`
      WITH candidate AS (
        SELECT pending."id"
        FROM "outbox_events" AS pending
        WHERE pending."eventType" = ${REMINDER_RECONCILE_EVENT}
          AND pending."eventId" IS NOT NULL
          AND pending."aggregateType" = 'Reservation'
          AND pending."status" IN ('QUEUED', 'RETRY', 'PROCESSING')
          AND pending."availableAt" <= ${now}
          AND NOT EXISTS (
            SELECT 1
            FROM "outbox_events" AS earlier
            WHERE earlier."eventType" = ${REMINDER_RECONCILE_EVENT}
              AND earlier."aggregateType" = pending."aggregateType"
              AND earlier."aggregateId" = pending."aggregateId"
              AND (
                earlier."version" < pending."version"
                OR (
                  earlier."version" = pending."version"
                  AND (
                    earlier."createdAt" < pending."createdAt"
                    OR (
                      earlier."createdAt" = pending."createdAt"
                      AND earlier."id" < pending."id"
                    )
                  )
                )
              )
              AND earlier."status" NOT IN ('PROCESSED', 'SUPERSEDED', 'DLQ')
          )
        ORDER BY pending."aggregateId", pending."version", pending."createdAt", pending."id"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE "outbox_events" AS claimed
      SET "status" = 'PROCESSING',
          "attempts" = claimed."attempts" + 1,
          "availableAt" = ${leaseUntil},
          "lastError" = NULL,
          "processingToken" = ${processingToken}
      FROM candidate
      WHERE claimed."id" = candidate."id"
      RETURNING claimed."id",
                claimed."eventId" AS "eventId",
                claimed."aggregateId" AS "aggregateId",
                claimed."version",
                claimed."attempts",
                claimed."processingToken" AS "processingToken"
    `);
    return rows[0] ?? null;
  }

  private async reconcile(
    event: ClaimedReminderEvent,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const owned = await transaction.$queryRaw<Array<{ id: string }>>(
            Prisma.sql`
              SELECT "id"
              FROM "outbox_events"
              WHERE "id" = ${event.id}
                AND "eventId" = ${event.eventId}
                AND "status" = 'PROCESSING'
                AND "processingToken" = ${event.processingToken}
                AND "version" = ${event.version}
              FOR UPDATE
            `,
          );
          if (owned.length === 0) return false;

          const supersedingEvent = await transaction.outboxEvent.findFirst({
            where: {
              id: { not: event.id },
              aggregateType: 'Reservation',
              aggregateId: event.aggregateId,
              eventType: REMINDER_RECONCILE_EVENT,
              version: { gte: event.version },
              status: { in: [...REMINDER_OUTBOX_TERMINAL_STATUSES] },
            },
            select: { id: true },
          });
          if (supersedingEvent) {
            await this.complete(transaction, event, now, 'SUPERSEDED');
            return true;
          }

          const reservation = await transaction.reservation.findUnique({
            where: { id: event.aggregateId },
          });
          if (reservation) {
            await this.reminders.reconcileForReservation(reservation);
          } else {
            await this.reminders.removeForReservation(event.aggregateId);
          }
          await this.complete(transaction, event, now, 'PROCESSED');
          return true;
        },
        { maxWait: 5_000, timeout: 60_000 },
      );
    } catch (error) {
      const retainedOwnership = await this.retry(event, now, error);
      if (!retainedOwnership) return false;
      throw error;
    }
  }

  private async complete(
    transaction: Prisma.TransactionClient,
    event: ClaimedReminderEvent,
    now: Date,
    status: 'PROCESSED' | 'SUPERSEDED',
  ): Promise<void> {
    const result = await transaction.outboxEvent.updateMany({
      where: {
        id: event.id,
        eventId: event.eventId,
        status: 'PROCESSING',
        processingToken: event.processingToken,
      },
      data: {
        status,
        processedAt: now,
        availableAt: now,
        lastError: null,
        processingToken: null,
      },
    });
    if (result.count !== 1) {
      throw new Error(`Reminder lease ownership lost for ${event.id}`);
    }
  }

  private async retry(
    event: ClaimedReminderEvent,
    now: Date,
    error: unknown,
  ): Promise<boolean> {
    const delay = Math.min(
      1_000 * 2 ** Math.max(0, event.attempts - 1),
      REMINDER_OUTBOX_MAX_RETRY_DELAY_MS,
    );
    const result = await this.prisma.outboxEvent.updateMany({
      where: {
        id: event.id,
        eventId: event.eventId,
        status: 'PROCESSING',
        processingToken: event.processingToken,
      },
      data: {
        status:
          event.attempts >= REMINDER_OUTBOX_MAX_ATTEMPTS ? 'DLQ' : 'RETRY',
        availableAt: new Date(now.getTime() + delay),
        lastError: error instanceof Error ? error.message : String(error),
        processedAt:
          event.attempts >= REMINDER_OUTBOX_MAX_ATTEMPTS ? now : null,
        processingToken: null,
      },
    });
    return result.count === 1;
  }
}
