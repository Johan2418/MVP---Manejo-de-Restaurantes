/* eslint-disable @typescript-eslint/require-await -- in-memory adapters preserve Prisma and BullMQ's asynchronous contracts. */
import { Channel, ReservationStatus, type Reservation } from '@prisma/client';
import type { Queue } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import { RemindersService } from '../reminders/reminders.service';
import {
  backfillActiveReservationTables,
  UnresolvedActiveReservationsError,
  type ReservationBackfillClient,
} from '../../prisma/scripts/backfill-active-reservation-tables';
import { ReservationApplicationService } from './reservation-application.service';
import { ReservationPolicyService } from './reservation-policy.service';

const startsAtLocal = '2099-08-17T12:00';
const startsAt = new Date('2099-08-17T17:00:00.000Z');

type TableFixture = {
  id: string;
  restaurantId: string;
  capacity: number;
  isActive: boolean;
};

type RestaurantFixture = {
  id: string;
  tenantId: string;
  timezone: string;
  defaultDurationMinutes: number;
  minimumLeadMinutes: number;
  maxPartySize: number;
  reminderHoursBefore: number;
  openingHours: Array<{
    dayOfWeek: number;
    openTime: string;
    closeTime: string;
    enabled: boolean;
  }>;
};

type FixtureState = {
  restaurant: RestaurantFixture;
  tables: TableFixture[];
  reservations: Reservation[];
  audits: Array<Record<string, unknown>>;
  outbox: Array<Record<string, unknown>>;
  failNextCreateWithExclusion: boolean;
};

type StoredJob = {
  name: string;
  data: { reservationId: string };
  options: { jobId: string; delay: number };
};

class InMemoryQueue {
  readonly jobs = new Map<string, StoredJob>();

  async add(
    name: string,
    data: { reservationId: string },
    options: { jobId: string; delay: number },
  ): Promise<StoredJob> {
    const existing = this.jobs.get(options.jobId);
    if (existing) return existing;
    const job = { name, data, options };
    this.jobs.set(options.jobId, job);
    return job;
  }

  async remove(jobId: string): Promise<number> {
    return this.jobs.delete(jobId) ? 1 : 0;
  }
}

describe('ReservationApplicationService', () => {
  it('creates a reservation through a caller-owned transaction while retaining allocation, audit, and outbox writes', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    const service = makeService(fixture);

    const result = await fixture.prisma.$transaction((transaction) =>
      service.createInTransaction(transaction, command()),
    );

    expect(result).toEqual({
      kind: 'reserved',
      reservationId: 'reservation-1',
      tableId: 'only-table',
    });
    expect(fixture.state.reservations).toHaveLength(1);
    expect(fixture.state.audits).toHaveLength(1);
    expect(fixture.state.outbox).toHaveLength(2);
  });

  it('allocates the smallest active table that can seat the party', async () => {
    const fixture = makeFixture([
      table('large', 6),
      table('small', 2),
      table('medium', 4),
    ]);
    const service = makeService(fixture);

    const result = await service.create(command({ partySize: 3 }));

    expect(result).toEqual({
      kind: 'reserved',
      reservationId: 'reservation-1',
      tableId: 'medium',
    });
    expect(fixture.state.reservations).toHaveLength(1);
    expect(fixture.state.reservations[0].tableId).toBe('medium');
    expect(fixture.state.audits).toHaveLength(1);
    expect(fixture.state.outbox).toHaveLength(2);
    expect(fixture.queue.jobs.size).toBe(0);
    expect(fixture.state.outbox[1]).toMatchObject({
      aggregateId: 'reservation-1',
      eventType: 'reservation.reminder.reconcile',
      version: 1,
      status: 'QUEUED',
    });
  });

  it('uses the requested duration for allocation and persistence', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    const service = makeService(fixture);

    await service.create(command({ durationMinutes: 120 }));

    expect(fixture.state.reservations[0].durationMinutes).toBe(120);
  });

  it('rejects an illegal initial status without mutation artifacts', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    const service = makeService(fixture);
    const invalidCommand = {
      ...command(),
      initialStatus: ReservationStatus.CANCELLED,
    } as Parameters<ReservationApplicationService['create']>[0];

    await expect(service.create(invalidCommand)).rejects.toThrow(
      'Cannot create reservation in status CANCELLED',
    );

    expect(fixture.state.reservations).toEqual([]);
    expect(fixture.state.audits).toEqual([]);
    expect(fixture.state.outbox).toEqual([]);
    expect(fixture.queue.jobs.size).toBe(0);
  });

  it('creates an initially confirmed reservation within one application transaction', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    const service = makeService(fixture);

    const result = await service.create(
      command({ initialStatus: ReservationStatus.CONFIRMED }),
    );

    expect(result).toEqual({
      kind: 'reserved',
      reservationId: 'reservation-1',
      tableId: 'only-table',
    });
    expect(fixture.state.reservations[0].status).toBe(
      ReservationStatus.CONFIRMED,
    );
    expect(fixture.state.audits.map((audit) => audit.action)).toEqual([
      'RESERVATION_CREATED',
      'RESERVATION_CONFIRMED',
    ]);
    expect(fixture.state.outbox.map((event) => event.eventType)).toEqual([
      'reservation.requested',
      'reservation.reminder.reconcile',
      'reservation.confirmed',
      'reservation.reminder.reconcile',
    ]);
  });

  it('returns the next ordered alternatives when PostgreSQL rejects a stale allocation', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    fixture.state.failNextCreateWithExclusion = true;
    const service = makeService(fixture);

    const result = await service.create(command());

    expect(result.kind).toBe('alternatives');
    if (result.kind !== 'alternatives')
      throw new Error('Expected alternatives');
    expect(result.slots[0]).toEqual({
      startsAt: new Date('2099-08-17T18:30:00.000Z'),
      startsAtLocal: '2099-08-17T13:30',
      tableId: 'only-table',
      capacity: 4,
    });
    expect(result.slots.map((slot) => slot.startsAt.getTime())).toEqual(
      [...result.slots]
        .map((slot) => slot.startsAt.getTime())
        .sort((left, right) => left - right),
    );
  });

  it('reschedules atomically and queues ordered reminder reconciliation', async () => {
    const existing = reservation({
      id: 'reservation-existing',
      tableId: 'only-table',
      startsAt: new Date('2099-08-17T16:00:00.000Z'),
    });
    const fixture = makeFixture([table('only-table', 4)], [existing]);
    fixture.queue.jobs.set('reminder-reservation-existing', {
      name: 'send-reminder',
      data: { reservationId: existing.id },
      options: { jobId: 'reminder-reservation-existing', delay: 1 },
    });
    fixture.queue.jobs.set('no-show-reservation-existing', {
      name: 'auto-no-show',
      data: { reservationId: existing.id },
      options: { jobId: 'no-show-reservation-existing', delay: 1 },
    });
    const service = makeService(fixture);

    const result = await service.reschedule({
      ...command(),
      startsAtLocal: '2099-08-17T14:00',
      reservationId: existing.id,
    });

    expect(result).toEqual({
      kind: 'reserved',
      reservationId: existing.id,
      tableId: 'only-table',
    });
    expect(fixture.state.reservations[0].startsAt).toEqual(
      new Date('2099-08-17T19:00:00.000Z'),
    );
    expect(fixture.queue.jobs.size).toBe(2);
    expect(
      fixture.queue.jobs.get('reminder-reservation-existing')?.options.delay,
    ).toBe(1);
    expect(fixture.state.outbox[1]).toMatchObject({
      aggregateId: existing.id,
      eventType: 'reservation.reminder.reconcile',
      version: 1,
    });
  });

  it('preserves an exact PATCH instant and uses it for overlap allocation', async () => {
    const exactStartsAt = new Date('2099-08-17T17:00:59.999Z');
    const existing = reservation({
      id: 'reservation-existing',
      tableId: 'small',
      startsAt: new Date('2099-08-17T16:00:00.000Z'),
    });
    const conflict = reservation({
      id: 'reservation-conflict',
      tableId: 'small',
      startsAt: new Date('2099-08-17T18:30:30.000Z'),
    });
    const fixture = makeFixture(
      [table('small', 2), table('fallback', 4)],
      [existing, conflict],
    );
    const service = makeService(fixture);

    const result = await service.updateDetails({
      tenantId: existing.tenantId,
      restaurantId: existing.restaurantId,
      reservationId: existing.id,
      startsAt: exactStartsAt,
    });

    expect(result).toEqual({
      kind: 'reserved',
      reservationId: existing.id,
      tableId: 'fallback',
    });
    expect(fixture.state.reservations[0].startsAt).toEqual(exactStartsAt);
    expect(fixture.state.reservations[0].tableId).toBe('fallback');
  });

  it('confirms a tenant-scoped requested reservation and records its durable event', async () => {
    const existing = reservation({ id: 'to-confirm', tableId: 'only-table' });
    const fixture = makeFixture([table('only-table', 4)], [existing]);
    const service = makeService(fixture);

    await service.confirm({
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      reservationId: existing.id,
    });

    expect(fixture.state.reservations[0].status).toBe(
      ReservationStatus.CONFIRMED,
    );
    expect(fixture.state.audits[0]).toMatchObject({
      action: 'RESERVATION_CONFIRMED',
      targetId: existing.id,
    });
    expect(fixture.state.outbox[0]).toMatchObject({
      aggregateId: existing.id,
      eventType: 'reservation.confirmed',
    });
    expect(fixture.state.outbox[1]).toMatchObject({
      aggregateId: existing.id,
      eventType: 'reservation.reminder.reconcile',
      version: 1,
    });
    expect(fixture.queue.jobs.size).toBe(0);
  });

  it('increments reminder reconciliation versions within the aggregate', async () => {
    const fixture = makeFixture([table('only-table', 4)]);
    const service = makeService(fixture);

    const created = await service.create(command());
    if (created.kind !== 'reserved') throw new Error('Expected reservation');
    await service.confirm({
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      reservationId: created.reservationId,
    });

    expect(
      fixture.state.outbox
        .filter((event) => event.eventType === 'reservation.reminder.reconcile')
        .map((event) => event.version),
    ).toEqual([1, 2]);
  });

  it('cancels a tenant-scoped reservation and queues reminder cleanup', async () => {
    const existing = reservation({ id: 'to-cancel', tableId: 'only-table' });
    const fixture = makeFixture([table('only-table', 4)], [existing]);
    fixture.queue.jobs.set('reminder-to-cancel', {
      name: 'send-reminder',
      data: { reservationId: existing.id },
      options: { jobId: 'reminder-to-cancel', delay: 1 },
    });
    fixture.queue.jobs.set('no-show-to-cancel', {
      name: 'auto-no-show',
      data: { reservationId: existing.id },
      options: { jobId: 'no-show-to-cancel', delay: 1 },
    });
    const service = makeService(fixture);

    await service.cancel({
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      reservationId: existing.id,
      reason: 'Guest changed plans',
    });

    expect(fixture.state.reservations[0]).toMatchObject({
      status: ReservationStatus.CANCELLED,
      internalNotes: 'Cancellation reason: Guest changed plans',
    });
    expect(fixture.queue.jobs.size).toBe(2);
    expect(fixture.state.outbox[1]).toMatchObject({
      aggregateId: existing.id,
      eventType: 'reservation.reminder.reconcile',
      version: 1,
    });
  });

  it('keeps one current no-show job after the reminder was already sent', async () => {
    const confirmed = reservation({
      id: 'already-reminded',
      status: ReservationStatus.CONFIRMED,
      reminderSentAt: new Date('2099-08-17T15:00:00.000Z'),
    });
    const fixture = makeFixture([table('only-table', 4)], [confirmed]);
    fixture.queue.jobs.set('reminder-already-reminded', {
      name: 'send-reminder',
      data: { reservationId: confirmed.id },
      options: { jobId: 'reminder-already-reminded', delay: 1 },
    });
    fixture.queue.jobs.set('no-show-already-reminded', {
      name: 'auto-no-show',
      data: { reservationId: confirmed.id },
      options: { jobId: 'no-show-already-reminded', delay: 1 },
    });
    const reminders = new RemindersService(
      fixture.queue as unknown as Queue,
      fixture.prisma,
    );

    await reminders.reconcileForReservation(confirmed);

    expect(fixture.queue.jobs.size).toBe(1);
    expect(fixture.queue.jobs.has('reminder-already-reminded')).toBe(false);
    expect(fixture.queue.jobs.get('no-show-already-reminded')).toMatchObject({
      name: 'auto-no-show',
      data: { reservationId: confirmed.id },
    });
    expect(
      fixture.queue.jobs.get('no-show-already-reminded')?.options.delay,
    ).toBeGreaterThan(1);
  });

  it('records reminder delivery through the transactional mutation boundary', async () => {
    const requested = reservation({ id: 'reminded', tableId: 'only-table' });
    const fixture = makeFixture([table('only-table', 4)], [requested]);
    const service = makeService(fixture);
    const sentAt = new Date('2099-08-17T15:00:00.000Z');

    await service.markReminderSent(
      {
        tenantId: requested.tenantId,
        restaurantId: requested.restaurantId,
        reservationId: requested.id,
        sentAt,
        expectedStartsAt: requested.startsAt,
        expectedDurationMinutes: requested.durationMinutes,
      },
      { auditMetadata: { channel: Channel.SMS } },
    );

    expect(fixture.state.reservations[0].reminderSentAt).toEqual(sentAt);
    expect(fixture.state.audits[0]).toMatchObject({
      action: 'RESERVATION_REMINDER_SENT',
      targetId: requested.id,
    });
    expect(fixture.state.outbox[0]).toMatchObject({
      aggregateId: requested.id,
      eventType: 'reservation.reminder.sent',
    });
  });
});

describe('active reservation table backfill', () => {
  it('allocates missing tables chronologically using the smallest adequate free table', async () => {
    const reservations = [
      reservation({
        id: 'later',
        tableId: null,
        startsAt: new Date('2099-08-17T20:00:00.000Z'),
        partySize: 2,
      }),
      reservation({
        id: 'earlier',
        tableId: null,
        startsAt: new Date('2099-08-17T17:00:00.000Z'),
        partySize: 3,
      }),
    ];
    const client = makeBackfillClient(
      [table('large', 6), table('small', 2), table('medium', 4)],
      reservations,
    );

    await backfillActiveReservationTables(client);

    expect(reservations.find((item) => item.id === 'earlier')?.tableId).toBe(
      'medium',
    );
    expect(reservations.find((item) => item.id === 'later')?.tableId).toBe(
      'small',
    );
  });

  it('reports every unresolved ID and rolls back provisional assignments', async () => {
    const reservations = [
      reservation({ id: 'fits', tableId: null, partySize: 2 }),
      reservation({
        id: 'cannot-fit',
        tableId: null,
        startsAt: new Date('2099-08-17T20:00:00.000Z'),
        partySize: 8,
      }),
    ];
    const client = makeBackfillClient([table('small', 2)], reservations);

    await expect(backfillActiveReservationTables(client)).rejects.toEqual(
      new UnresolvedActiveReservationsError(['cannot-fit']),
    );
    expect(reservations.every((item) => item.tableId === null)).toBe(true);
  });
});

function makeService(fixture: ReturnType<typeof makeFixture>) {
  return new ReservationApplicationService(
    fixture.prisma,
    new ReservationPolicyService(),
    new AuditService(fixture.prisma),
  );
}

function command(
  overrides: Partial<
    Parameters<ReservationApplicationService['create']>[0]
  > = {},
) {
  return {
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    guest: { name: 'Ana', phone: '+593999000001' },
    startsAtLocal,
    partySize: 2,
    channel: Channel.WEB,
    ...overrides,
  };
}

function table(id: string, capacity: number): TableFixture {
  return { id, restaurantId: 'restaurant-1', capacity, isActive: true };
}

function reservation(
  overrides: Partial<Reservation> & Pick<Reservation, 'id'>,
): Reservation {
  return {
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    guestId: 'guest-1',
    tableId: 'only-table',
    startsAt,
    durationMinutes: 90,
    partySize: 2,
    status: ReservationStatus.REQUESTED,
    channel: Channel.WEB,
    customerNotes: null,
    internalNotes: null,
    cancelledAt: null,
    completedAt: null,
    reminderSentAt: null,
    createdAt: new Date('2099-01-01T00:00:00.000Z'),
    updatedAt: new Date('2099-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeFixture(tables: TableFixture[], reservations: Reservation[] = []) {
  const state: FixtureState = {
    restaurant: {
      id: 'restaurant-1',
      tenantId: 'tenant-1',
      timezone: 'America/Guayaquil',
      defaultDurationMinutes: 90,
      minimumLeadMinutes: 60,
      maxPartySize: 8,
      reminderHoursBefore: 2,
      openingHours: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek,
        openTime: '00:00',
        closeTime: '23:59',
        enabled: true,
      })),
    },
    tables,
    reservations,
    audits: [],
    outbox: [],
    failNextCreateWithExclusion: false,
  };
  const queue = new InMemoryQueue();
  let nextReservationId = reservations.length + 1;

  const transaction = {
    $queryRaw: async (query?: { values?: unknown[] }) => {
      const partySize =
        query?.values?.find((value) => typeof value === 'number') ?? 1;
      return [...state.tables]
        .filter((item) => item.isActive && item.capacity >= Number(partySize))
        .sort(
          (left, right) =>
            left.capacity - right.capacity || left.id.localeCompare(right.id),
        );
    },
    restaurant: {
      findFirst: async () => state.restaurant,
      findUnique: async () => state.restaurant,
    },
    table: {
      findMany: async () => [...state.tables],
    },
    guest: {
      upsert: async () => ({ id: 'guest-1' }),
    },
    reservation: {
      findFirst: async (args: { where: { id?: string } }) =>
        state.reservations.find((item) => item.id === args.where.id) ?? null,
      findMany: async (args?: { where?: { id?: { not?: string } } }) =>
        state.reservations.filter(
          (item) => !args?.where?.id?.not || item.id !== args.where.id.not,
        ),
      create: async (args: { data: Partial<Reservation> }) => {
        if (state.failNextCreateWithExclusion) {
          state.failNextCreateWithExclusion = false;
          state.reservations.push(
            reservation({ id: 'concurrent-winner', tableId: 'only-table' }),
          );
          throw Object.assign(
            new Error(
              'violates exclusion constraint "reservations_active_table_exclusion"',
            ),
            { code: 'P2004', meta: { database_error: 'SQLSTATE 23P01' } },
          );
        }
        const created = reservation({
          id: `reservation-${nextReservationId++}`,
          ...args.data,
        });
        state.reservations.push(created);
        return created;
      },
      update: async (args: {
        where: { id: string };
        data: Partial<Reservation>;
      }) => {
        const index = state.reservations.findIndex(
          (item) => item.id === args.where.id,
        );
        state.reservations[index] = {
          ...state.reservations[index],
          ...args.data,
          updatedAt: new Date(),
        };
        return state.reservations[index];
      },
    },
    auditEvent: {
      create: async (args: { data: Record<string, unknown> }) => {
        state.audits.push(args.data);
        return args.data;
      },
    },
    outboxEvent: {
      aggregate: async (args: {
        where: {
          aggregateType: string;
          aggregateId: string;
          eventType: string;
        };
      }) => {
        const versions = state.outbox
          .filter(
            (event) =>
              event.aggregateType === args.where.aggregateType &&
              event.aggregateId === args.where.aggregateId &&
              event.eventType === args.where.eventType,
          )
          .map((event) => Number(event.version));
        return {
          _max: {
            version: versions.length > 0 ? Math.max(...versions) : null,
          },
        };
      },
      create: async (args: { data: Record<string, unknown> }) => {
        state.outbox.push(args.data);
        return args.data;
      },
    },
  };
  const prisma = {
    ...transaction,
    $transaction: async <T>(
      callback: (client: typeof transaction) => Promise<T>,
    ) => callback(transaction),
  } as unknown as PrismaService;
  return { state, prisma, queue };
}

function makeBackfillClient(
  tables: TableFixture[],
  reservations: Reservation[],
): ReservationBackfillClient {
  const transaction = {
    $executeRaw: async () => 0,
    table: { findMany: async () => tables },
    reservation: {
      findMany: async () => reservations,
      updateMany: async (args: {
        where: { id: string; tableId: null };
        data: { tableId: string };
      }) => {
        const item = reservations.find(
          (reservationItem) =>
            reservationItem.id === args.where.id &&
            reservationItem.tableId === args.where.tableId,
        );
        if (item) item.tableId = args.data.tableId;
        return { count: item ? 1 : 0 };
      },
    },
  };
  return {
    $transaction: async <T>(
      callback: (client: typeof transaction) => Promise<T>,
    ) => {
      const originalTableIds = reservations.map((item) => item.tableId);
      try {
        return await callback(transaction);
      } catch (error) {
        reservations.forEach((item, index) => {
          item.tableId = originalTableIds[index];
        });
        throw error;
      }
    },
  };
}
