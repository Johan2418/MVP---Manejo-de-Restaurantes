import { Channel, Prisma, ReservationStatus } from '@prisma/client';
import { AuditService } from '../src/audit/audit.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReservationApplicationService } from '../src/reservations/reservation-application.service';
import { ReservationPolicyService } from '../src/reservations/reservation-policy.service';
import { backfillActiveReservationTables } from '../prisma/scripts/backfill-active-reservation-tables';

describe('reservation allocation PostgreSQL invariant', () => {
  const prisma = new PrismaService();
  const tenantIds: string[] = [];

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    if (tenantIds.length === 0) return;
    await prisma.tenant.deleteMany({
      where: { id: { in: tenantIds.splice(0) } },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('serializes overlapping application-service creates on the candidate table lock', async () => {
    const setup = await createRestaurantWithOneTable(prisma);
    tenantIds.push(setup.tenantId);
    const firstService = new ReservationApplicationService(
      prisma,
      new ReservationPolicyService(),
      new AuditService(prisma),
    );
    const secondService = new ReservationApplicationService(
      prisma,
      new ReservationPolicyService(),
      new AuditService(prisma),
    );
    const barrierKey = 4_202_608_174;
    let releaseBarrier: () => void = () => undefined;
    const barrierRelease = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let reportBarrierHeld: () => void = () => undefined;
    const barrierHeld = new Promise<void>((resolve) => {
      reportBarrierHeld = resolve;
    });
    let blocker: Promise<unknown> | undefined;
    let first:
      Promise<Awaited<ReturnType<typeof firstService.create>>> | undefined;
    let second:
      Promise<Awaited<ReturnType<typeof secondService.create>>> | undefined;

    await prisma.$executeRawUnsafe(
      'DROP TRIGGER IF EXISTS task4b_pause_first_create_trigger ON "guests"',
    );
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION task4b_pause_first_create()
      RETURNS trigger AS $$
      BEGIN
        IF NEW.name = 'Barrier First' THEN
          PERFORM pg_advisory_xact_lock(${barrierKey});
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER task4b_pause_first_create_trigger
      BEFORE INSERT ON "guests"
      FOR EACH ROW EXECUTE FUNCTION task4b_pause_first_create()
    `);

    try {
      blocker = prisma.$transaction(
        async (transaction) => {
          await transaction.$queryRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(${barrierKey}) IS NULL AS "acquired"`,
          );
          reportBarrierHeld();
          await barrierRelease;
        },
        { timeout: 15_000 },
      );
      await Promise.race([barrierHeld, blocker]);

      first = firstService.create({
        tenantId: setup.tenantId,
        restaurantId: setup.restaurantId,
        guest: { name: 'Barrier First', phone: '+593999100001' },
        startsAtLocal: '2099-08-17T12:00',
        partySize: 2,
        channel: Channel.WEB,
      });
      await waitForDatabaseWait(prisma, {
        queryFragments: ['INSERT', '"guests"'],
      });

      second = secondService.create({
        tenantId: setup.tenantId,
        restaurantId: setup.restaurantId,
        guest: { name: 'Second', phone: '+593999100002' },
        startsAtLocal: '2099-08-17T12:00',
        partySize: 2,
        channel: Channel.WEB,
      });
      await waitForDatabaseWait(prisma, {
        queryFragments: ['FROM "tables"', 'FOR UPDATE'],
      });

      releaseBarrier();
      const results = await Promise.all([first, second]);

      expect(
        results.filter((result) => result.kind === 'reserved'),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.kind === 'alternatives'),
      ).toHaveLength(1);
      expect(
        await prisma.reservation.count({
          where: {
            restaurantId: setup.restaurantId,
            status: {
              in: [ReservationStatus.REQUESTED, ReservationStatus.CONFIRMED],
            },
          },
        }),
      ).toBe(1);
      expect(
        await prisma.reservation.count({
          where: {
            restaurantId: setup.restaurantId,
            status: {
              in: [ReservationStatus.REQUESTED, ReservationStatus.CONFIRMED],
            },
            tableId: null,
          },
        }),
      ).toBe(0);
    } finally {
      releaseBarrier();
      const pending = [blocker, first, second].filter(
        (promise): promise is Promise<unknown> => Boolean(promise),
      );
      await Promise.allSettled(pending);
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS task4b_pause_first_create_trigger ON "guests"',
      );
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS task4b_pause_first_create()',
      );
    }
  }, 20_000);

  it('rejects direct overlapping or tableless active writes at the database boundary', async () => {
    const setup = await createRestaurantWithOneTable(prisma);
    tenantIds.push(setup.tenantId);
    const guest = await prisma.guest.create({
      data: {
        tenantId: setup.tenantId,
        name: 'Database invariant',
        phone: '+593999100003',
      },
    });
    const baseData = {
      tenantId: setup.tenantId,
      restaurantId: setup.restaurantId,
      guestId: guest.id,
      tableId: setup.tableId,
      startsAt: new Date('2099-08-17T17:00:00.000Z'),
      durationMinutes: 90,
      partySize: 2,
      status: ReservationStatus.REQUESTED,
      channel: Channel.WEB,
    } satisfies Prisma.ReservationUncheckedCreateInput;
    await prisma.reservation.create({ data: baseData });

    await expect(
      prisma.reservation.create({
        data: { ...baseData, id: undefined, guestId: null },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservation.create({
        data: {
          ...baseData,
          id: undefined,
          guestId: null,
          tableId: null,
          startsAt: new Date('2099-08-17T20:00:00.000Z'),
        },
      }),
    ).rejects.toThrow();
  });

  it('blocks a concurrent legacy insert until backfill commits, then rejects the overlap', async () => {
    const setup = await createRestaurantWithOneTable(prisma);
    tenantIds.push(setup.tenantId);
    let backfill: Promise<void> | undefined;
    let legacyInsert: Promise<unknown> | undefined;

    try {
      await prisma.$executeRawUnsafe(
        'ALTER TABLE "reservations" DROP CONSTRAINT "reservations_active_table_required"',
      );
      await prisma.reservation.create({
        data: {
          tenantId: setup.tenantId,
          restaurantId: setup.restaurantId,
          tableId: null,
          startsAt: new Date('2099-08-17T17:00:00.000Z'),
          durationMinutes: 90,
          partySize: 2,
          status: ReservationStatus.REQUESTED,
          channel: Channel.WEB,
        },
      });
      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION task4b_pause_backfill() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD."tableId" IS NULL AND NEW."tableId" IS NOT NULL THEN
            PERFORM pg_sleep(1);
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER task4b_pause_backfill_trigger
        BEFORE UPDATE OF "tableId" ON "reservations"
        FOR EACH ROW EXECUTE FUNCTION task4b_pause_backfill()
      `);

      backfill = backfillActiveReservationTables(prisma);
      await waitForBackfillPause(prisma);
      legacyInsert = prisma.reservation.create({
        data: {
          tenantId: setup.tenantId,
          restaurantId: setup.restaurantId,
          tableId: setup.tableId,
          startsAt: new Date('2099-08-17T17:00:00.000Z'),
          durationMinutes: 90,
          partySize: 2,
          status: ReservationStatus.CONFIRMED,
          channel: Channel.PHONE,
        },
      });

      const writerState = await Promise.race([
        legacyInsert.then(
          () => 'settled',
          () => 'settled',
        ),
        delay(150).then(() => 'blocked'),
      ]);

      expect(writerState).toBe('blocked');
      await expect(backfill).resolves.toBeUndefined();
      await expect(legacyInsert).rejects.toThrow();
      expect(
        await prisma.reservation.findMany({
          where: { restaurantId: setup.restaurantId },
          select: { status: true, tableId: true },
        }),
      ).toEqual([
        {
          status: ReservationStatus.REQUESTED,
          tableId: setup.tableId,
        },
      ]);
    } finally {
      const pending: Promise<unknown>[] = [];
      if (backfill) pending.push(backfill);
      if (legacyInsert) pending.push(legacyInsert);
      await Promise.allSettled(pending);
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS task4b_pause_backfill_trigger ON "reservations"',
      );
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS task4b_pause_backfill()',
      );
      await prisma.tenant.deleteMany({ where: { id: setup.tenantId } });
      tenantIds.splice(tenantIds.indexOf(setup.tenantId), 1);
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "reservations"
        ADD CONSTRAINT "reservations_active_table_required"
        CHECK (
          "status" NOT IN ('REQUESTED', 'CONFIRMED') OR "tableId" IS NOT NULL
        )
      `);
    }
  });
});

async function waitForDatabaseWait(
  prisma: PrismaService,
  input: { queryFragments: string[] },
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const activities = await prisma.$queryRaw<
      Array<{ query: string; waitEventType: string | null }>
    >(Prisma.sql`
      SELECT query, wait_event_type AS "waitEventType"
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND state = 'active'
    `);
    if (
      activities.some(
        (activity) =>
          activity.waitEventType === 'Lock' &&
          input.queryFragments.every((fragment) =>
            activity.query.includes(fragment),
          ),
      )
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for a PostgreSQL lock on query containing ${input.queryFragments.join(', ')}`,
  );
}

async function createRestaurantWithOneTable(prisma: PrismaService) {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const tenant = await prisma.tenant.create({
    data: { name: `Concurrency ${suffix}`, slug: `concurrency-${suffix}` },
  });
  const restaurant = await prisma.restaurant.create({
    data: {
      tenantId: tenant.id,
      name: 'Concurrency restaurant',
      timezone: 'America/Guayaquil',
      defaultDurationMinutes: 90,
      minimumLeadMinutes: 0,
      maxPartySize: 4,
      openingHours: {
        create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          openTime: '00:00',
          closeTime: '23:59',
          enabled: true,
        })),
      },
    },
  });
  const table = await prisma.table.create({
    data: {
      restaurantId: restaurant.id,
      name: 'Only table',
      capacity: 2,
    },
  });
  return {
    tenantId: tenant.id,
    restaurantId: restaurant.id,
    tableId: table.id,
  };
}

async function waitForBackfillPause(prisma: PrismaService): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const [activity] = await prisma.$queryRaw<Array<{ sleeping: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event = 'PgSleep'
          AND query LIKE 'UPDATE%reservations%'
      ) AS sleeping
    `;
    if (activity.sleeping) return;
    await delay(50);
  }
  throw new Error('Backfill did not reach the controlled PostgreSQL pause');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
