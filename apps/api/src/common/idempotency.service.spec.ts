/* eslint-disable @typescript-eslint/require-await -- in-memory transaction doubles preserve Prisma's asynchronous contract. */
import { Channel, Prisma, ReservationStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  canonicalPublicBookingRequestHash,
  IdempotencyKeyReusedError,
  IdempotencyService,
} from './idempotency.service';

type IdempotencyRow = {
  id: string;
  restaurantId: string;
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  responseStatus: number;
  responseBody: Prisma.JsonValue;
  reservationId: string | null;
  createdAt: Date;
  completedAt: Date;
  expiresAt: Date;
};

const body = {
  name: 'Ana',
  phone: '+593 99 900 0001',
  email: null,
  startsAtLocal: '2099-08-17T12:00',
  partySize: 2,
};

describe('IdempotencyService', () => {
  it('hashes validated public booking bodies in their canonical property order', () => {
    expect(
      canonicalPublicBookingRequestHash({
        partySize: 2,
        startsAtLocal: '2099-08-17T12:00',
        phone: '+593 99 900 0001',
        name: 'Ana',
      }),
    ).toBe(canonicalPublicBookingRequestHash(body));
  });

  it('includes the requested duration in the canonical request hash', () => {
    expect(
      canonicalPublicBookingRequestHash({ ...body, durationMinutes: 120 }),
    ).not.toBe(
      canonicalPublicBookingRequestHash({ ...body, durationMinutes: 90 }),
    );
  });

  it('rejects a reused scoped key whose canonical request hash changed', async () => {
    const fixture = makeFixture([
      storedRow({ requestHash: canonicalPublicBookingRequestHash(body) }),
    ]);
    const service = new IdempotencyService(fixture.prisma);
    const execute = jest.fn(async () => response());

    await expect(
      service.execute({
        restaurantId: 'restaurant-1',
        scope: 'public-booking:restaurant-1',
        idempotencyKey: 'key-1',
        requestHash: canonicalPublicBookingRequestHash({
          ...body,
          partySize: 3,
        }),
        execute,
      }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);

    expect(execute).not.toHaveBeenCalled();
    expect(fixture.state.idempotency).toHaveLength(1);
  });

  it('returns the stored status and body for a matching scoped-key replay', async () => {
    const persisted = response({ reservationId: 'reservation-existing' });
    const fixture = makeFixture([
      storedRow({
        requestHash: canonicalPublicBookingRequestHash(body),
        responseStatus: persisted.status,
        responseBody: persisted.body,
        reservationId: persisted.reservationId,
      }),
    ]);
    const service = new IdempotencyService(fixture.prisma);
    const execute = jest.fn(async () => response());

    await expect(
      service.execute({
        restaurantId: 'restaurant-1',
        scope: 'public-booking:restaurant-1',
        idempotencyKey: 'key-1',
        requestHash: canonicalPublicBookingRequestHash(body),
        execute,
      }),
    ).resolves.toEqual({ kind: 'replayed', ...persisted });

    expect(execute).not.toHaveBeenCalled();
  });

  it('replaces an expired scoped key instead of replaying or growing duplicate records', async () => {
    const fixture = makeFixture([
      storedRow({ expiresAt: new Date('2000-01-01T00:00:00.000Z') }),
    ]);
    const service = new IdempotencyService(fixture.prisma);
    const execute = jest.fn(async () =>
      response({ reservationId: 'reservation-replaced' }),
    );

    await expect(
      service.execute({
        restaurantId: 'restaurant-1',
        scope: 'public-booking:restaurant-1',
        idempotencyKey: 'key-1',
        requestHash: canonicalPublicBookingRequestHash(body),
        execute,
      }),
    ).resolves.toMatchObject({
      kind: 'created',
      reservationId: 'reservation-replaced',
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(fixture.state.idempotency).toHaveLength(1);
    expect(fixture.state.idempotency[0].expiresAt.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it('commits the transaction-owned reservation mutation and response together', async () => {
    const fixture = makeFixture();
    const service = new IdempotencyService(fixture.prisma);

    const result = await service.execute({
      restaurantId: 'restaurant-1',
      scope: 'public-booking:restaurant-1',
      idempotencyKey: 'key-1',
      requestHash: canonicalPublicBookingRequestHash(body),
      execute: async (transaction) => {
        await createReservationMutation(transaction);
        return response();
      },
    });

    expect(result).toEqual({ kind: 'created', ...response() });
    expect(fixture.state.reservationWrites).toHaveLength(1);
    expect(fixture.state.idempotency).toEqual([
      expect.objectContaining({
        responseStatus: 201,
        responseBody: response().body,
        reservationId: 'reservation-1',
      }),
    ]);
  });

  it('rolls back the claim and mutation when an unexpected infrastructure error escapes', async () => {
    const fixture = makeFixture();
    const service = new IdempotencyService(fixture.prisma);

    await expect(
      service.execute({
        restaurantId: 'restaurant-1',
        scope: 'public-booking:restaurant-1',
        idempotencyKey: 'key-1',
        requestHash: canonicalPublicBookingRequestHash(body),
        execute: async (transaction) => {
          await createReservationMutation(transaction);
          throw new Error('database connection reset');
        },
      }),
    ).rejects.toThrow('database connection reset');

    expect(fixture.state.idempotency).toEqual([]);
    expect(fixture.state.reservationWrites).toEqual([]);
  });
});

function response(overrides: Partial<{ reservationId: string | null }> = {}) {
  return {
    status: 201,
    body: {
      reservationId: 'reservation-1',
      status: 'REQUESTED',
      startsAt: '2099-08-17T17:00:00.000Z',
    },
    reservationId: 'reservation-1',
    ...overrides,
  };
}

function storedRow(overrides: Partial<IdempotencyRow> = {}): IdempotencyRow {
  return {
    id: 'idempotency-1',
    restaurantId: 'restaurant-1',
    scope: 'public-booking:restaurant-1',
    idempotencyKey: 'key-1',
    requestHash: canonicalPublicBookingRequestHash(body),
    responseStatus: 201,
    responseBody: response().body,
    reservationId: 'reservation-1',
    createdAt: new Date('2099-08-17T17:00:00.000Z'),
    completedAt: new Date('2099-08-17T17:00:00.000Z'),
    expiresAt: new Date('2099-08-18T17:00:00.000Z'),
    ...overrides,
  };
}

function createReservationMutation(transaction: Prisma.TransactionClient) {
  return transaction.reservation.create({
    data: {
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      guestId: 'guest-1',
      tableId: 'table-1',
      startsAt: new Date('2099-08-17T17:00:00.000Z'),
      durationMinutes: 90,
      partySize: 2,
      status: ReservationStatus.REQUESTED,
      channel: Channel.WEB,
    },
  });
}

function makeFixture(initialRows: IdempotencyRow[] = []) {
  const state = {
    idempotency: structuredClone(initialRows),
    reservationWrites: [] as Array<Record<string, unknown>>,
  };

  const prisma = {
    $transaction: async <T>(
      callback: (transaction: Prisma.TransactionClient) => Promise<T>,
    ) => {
      const draft = structuredClone(state);
      const transaction = {
        publicBookingIdempotency: {
          findUnique: async (args: {
            where: {
              scope_idempotencyKey: {
                scope: string;
                idempotencyKey: string;
              };
            };
          }) =>
            draft.idempotency.find(
              (row) =>
                row.scope === args.where.scope_idempotencyKey.scope &&
                row.idempotencyKey ===
                  args.where.scope_idempotencyKey.idempotencyKey,
            ) ?? null,
          create: async (args: {
            data: Omit<IdempotencyRow, 'id' | 'createdAt'>;
          }) => {
            const row = storedRow({
              ...args.data,
              id: `idempotency-${draft.idempotency.length + 1}`,
            });
            draft.idempotency.push(row);
            return row;
          },
          delete: async (args: { where: { id: string } }) => {
            const index = draft.idempotency.findIndex(
              (row) => row.id === args.where.id,
            );
            if (index < 0) throw new Error('missing idempotency row');
            return draft.idempotency.splice(index, 1)[0];
          },
        },
        reservation: {
          create: async (args: { data: Record<string, unknown> }) => {
            draft.reservationWrites.push(args.data);
            return { id: 'reservation-1' };
          },
        },
        $queryRaw: async () => [],
        $executeRaw: async () => 0,
      } as unknown as Prisma.TransactionClient;
      const result = await callback(transaction);
      state.idempotency = draft.idempotency;
      state.reservationWrites = draft.reservationWrites;
      return result;
    },
  } as unknown as PrismaService;

  return { state, prisma };
}
