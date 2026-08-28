import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

export type PublicBookingRequestForHash = {
  name: string;
  phone: string;
  email?: string | null;
  startsAtLocal: string;
  partySize: number;
  durationMinutes?: number;
};

export type StoredPublicBookingResponse = {
  status: number;
  body: Prisma.InputJsonValue;
  reservationId?: string | null;
};

export type IdempotencyExecution = {
  kind: 'created' | 'replayed';
  status: number;
  body: Prisma.JsonValue;
  reservationId: string | null;
};

export class IdempotencyKeyReusedError extends Error {
  constructor() {
    super('Idempotency key was already used with a different request');
    this.name = 'IdempotencyKeyReusedError';
  }
}

type IdempotencyInput = {
  restaurantId: string;
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  execute: (
    transaction: Prisma.TransactionClient,
  ) => Promise<StoredPublicBookingResponse>;
};

type LockedIdempotencyRow = {
  id: string;
  requestHash: string;
  responseStatus: number;
  responseBody: Prisma.JsonValue;
  reservationId: string | null;
  expiresAt: Date;
};

export const PUBLIC_BOOKING_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;
const EXPIRED_CLEANUP_BATCH_SIZE = 100;

@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(input: IdempotencyInput): Promise<IdempotencyExecution> {
    return this.prisma.$transaction(async (transaction) => {
      const now = new Date();
      await transaction.$queryRaw(
        Prisma.sql`
          WITH acquired AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(
              hashtextextended(${JSON.stringify([input.scope, input.idempotencyKey])}, 0)
            )
          )
          SELECT 1::integer AS "locked" FROM acquired
        `,
      );
      await transaction.$executeRaw(Prisma.sql`
        DELETE FROM "public_booking_idempotency"
        WHERE "id" IN (
          SELECT "id"
          FROM "public_booking_idempotency"
          WHERE "expiresAt" <= ${now}
          ORDER BY "expiresAt" ASC
          LIMIT ${EXPIRED_CLEANUP_BATCH_SIZE}
        )
      `);
      const stored = await transaction.publicBookingIdempotency.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: input.scope,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (stored && stored.expiresAt.getTime() > now.getTime()) {
        return replayStored(stored, input.requestHash);
      }
      if (stored) {
        await transaction.publicBookingIdempotency.delete({
          where: { id: stored.id },
        });
      }

      const response = await input.execute(transaction);
      const completed = await transaction.publicBookingIdempotency.create({
        data: {
          restaurantId: input.restaurantId,
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          responseStatus: response.status,
          responseBody: response.body,
          reservationId: response.reservationId ?? null,
          completedAt: new Date(),
          expiresAt: new Date(
            now.getTime() + PUBLIC_BOOKING_IDEMPOTENCY_TTL_MS,
          ),
        },
      });

      return {
        kind: 'created',
        status: completed.responseStatus,
        body: completed.responseBody,
        reservationId: completed.reservationId,
      };
    }, transactionOptions());
  }
}

function replayStored(
  stored: LockedIdempotencyRow,
  requestHash: string,
): IdempotencyExecution {
  if (stored.requestHash !== requestHash) {
    throw new IdempotencyKeyReusedError();
  }
  return {
    kind: 'replayed',
    status: stored.responseStatus,
    body: stored.responseBody,
    reservationId: stored.reservationId,
  };
}

export function canonicalPublicBookingRequestHash(
  body: PublicBookingRequestForHash,
): string {
  const canonical = {
    name: body.name,
    phone: body.phone,
    email: body.email ?? null,
    startsAtLocal: body.startsAtLocal,
    partySize: body.partySize,
    durationMinutes: body.durationMinutes ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function transactionOptions() {
  return {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 5_000,
    timeout: 10_000,
  } as const;
}
