import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Channel, ReservationStatus } from '@prisma/client';
import { DomainEventsService } from '../domain-events/domain-events.service';
import { PrismaService } from '../prisma/prisma.service';
import { TablesService } from '../tables/tables.service';
import { ReservationApplicationService } from './reservation-application.service';
import { ReservationPolicyService } from './reservation-policy.service';
import { ReservationsService } from './reservations.service';
import * as restaurantDates from '../common/dates';

describe('reservation mutation architecture', () => {
  it('keeps every Prisma reservation write inside ReservationApplicationService', () => {
    const sourceRoot = join(__dirname, '..');
    const allowedWriter = join(
      sourceRoot,
      'reservations',
      'reservation-application.service.ts',
    );
    const writePattern =
      /\.reservation\.(?:create|update|updateMany|delete|deleteMany|upsert)\s*\(/;

    const offenders = typescriptFiles(sourceRoot)
      .filter((file) => file !== allowedWriter && !file.endsWith('.spec.ts'))
      .filter((file) => writePattern.test(readFileSync(file, 'utf8')))
      .map((file) => relative(sourceRoot, file).replaceAll('\\', '/'));

    expect(offenders).toEqual([]);
  });

  it('delegates create and update exactly once without a Prisma write API', async () => {
    const fixture = makeFacadeFixture(ReservationStatus.REQUESTED);

    await fixture.service.create('tenant-1', 'restaurant-1', {
      guestName: 'Ana',
      guestPhone: '+593999000001',
      startsAt: '2031-08-18T23:00:00.000Z',
      partySize: 2,
      channel: Channel.WEB,
    });
    await fixture.service.update('tenant-1', 'restaurant-1', 'reservation-1', {
      customerNotes: 'Window',
    });

    expect(fixture.application.create).toHaveBeenCalledTimes(1);
    expect(fixture.application.updateDetails).toHaveBeenCalledTimes(1);
    expect(Object.keys(fixture.prismaReservation)).toEqual([
      'findFirst',
      'findMany',
    ]);
  });

  it('delegates the exact PATCH instant without truncating seconds or milliseconds', async () => {
    const fixture = makeFacadeFixture(ReservationStatus.REQUESTED);

    await fixture.service.update('tenant-1', 'restaurant-1', 'reservation-1', {
      startsAt: '2031-08-18T23:00:59.999Z',
    });

    expect(fixture.application.updateDetails).toHaveBeenCalledWith(
      expect.objectContaining({
        startsAt: new Date('2031-08-18T23:00:59.999Z'),
      }),
      expect.any(Object),
    );
  });

  it('maps confirmed initial status into one application create command', async () => {
    const fixture = makeFacadeFixture(ReservationStatus.CONFIRMED);

    await fixture.service.create('tenant-1', 'restaurant-1', {
      guestName: 'Ana',
      guestPhone: '+593999000001',
      startsAt: '2031-08-18T23:00:00.000Z',
      partySize: 2,
      status: ReservationStatus.CONFIRMED,
    });

    expect(fixture.application.create).toHaveBeenCalledTimes(1);
    expect(fixture.application.create).toHaveBeenCalledWith(
      expect.objectContaining({
        initialStatus: ReservationStatus.CONFIRMED,
      }),
      expect.any(Object),
    );
    expect(fixture.application.confirm).not.toHaveBeenCalled();
  });

  it.each([
    {
      from: ReservationStatus.REQUESTED,
      to: ReservationStatus.CONFIRMED,
      delegate: 'confirm',
    },
    {
      from: ReservationStatus.REQUESTED,
      to: ReservationStatus.CANCELLED,
      delegate: 'cancel',
    },
    {
      from: ReservationStatus.CONFIRMED,
      to: ReservationStatus.COMPLETED,
      delegate: 'complete',
    },
    {
      from: ReservationStatus.CONFIRMED,
      to: ReservationStatus.NO_SHOW,
      delegate: 'markNoShow',
    },
  ] as const)(
    'delegates $from → $to exactly once to $delegate',
    async ({ from, to, delegate }) => {
      const fixture = makeFacadeFixture(from);

      await fixture.service.transition(
        'tenant-1',
        'restaurant-1',
        'reservation-1',
        { status: to },
      );

      expect(fixture.application[delegate]).toHaveBeenCalledTimes(1);
      const otherDelegates = [
        'confirm',
        'cancel',
        'complete',
        'markNoShow',
      ].filter((name) => name !== delegate) as Array<
        'confirm' | 'cancel' | 'complete' | 'markNoShow'
      >;
      for (const otherDelegate of otherDelegates) {
        expect(fixture.application[otherDelegate]).not.toHaveBeenCalled();
      }
    },
  );
});

describe('restaurant-local reservation reads', () => {
  it('queries a Guayaquil calendar day as its UTC half-open interval', async () => {
    const fixture = makeReadFixture();
    const hostDay = jest
      .spyOn(restaurantDates, 'parseLocalDate')
      .mockReturnValue(new Date('2031-08-18T00:00:00.000Z'));
    const hostDayEnd = jest
      .spyOn(restaurantDates, 'endOfDay')
      .mockReturnValue(new Date('2031-08-19T00:00:00.000Z'));

    try {
      await fixture.service.listByDate(
        'tenant-1',
        'restaurant-1',
        '2031-08-18',
      );
    } finally {
      hostDay.mockRestore();
      hostDayEnd.mockRestore();
    }

    const query = fixture.reservationQueries[0] as {
      where: { startsAt: { gte: Date; lt: Date } };
    };
    expect(query.where.startsAt).toEqual({
      gte: new Date('2031-08-18T05:00:00.000Z'),
      lt: new Date('2031-08-19T05:00:00.000Z'),
    });
  });

  it('uses the first valid instant when a restaurant local midnight is skipped', async () => {
    const fixture = makeReadFixture({ timezone: 'America/Santiago' });

    await fixture.service.listByDate('tenant-1', 'restaurant-1', '2026-09-06');

    const query = fixture.reservationQueries[0] as {
      where: { startsAt: { gte: Date; lt: Date } };
    };
    expect(query.where.startsAt).toEqual({
      gte: new Date('2026-09-06T04:00:00.000Z'),
      lt: new Date('2026-09-07T03:00:00.000Z'),
    });
  });

  it('uses the persisted policy and shared policy engine for availability', async () => {
    const fixture = makeReadFixture({
      openingHours: [
        {
          dayOfWeek: 1,
          openTime: '12:00',
          closeTime: '14:00',
          enabled: true,
        },
      ],
      tables: [
        {
          id: 'table-1',
          name: 'Patio',
          zone: 'Exterior',
          capacity: 4,
          isActive: true,
        },
      ],
      reservations: [
        {
          tableId: 'table-1',
          startsAt: new Date('2031-08-18T17:00:00.000Z'),
          durationMinutes: 60,
        },
      ],
    });

    await expect(
      fixture.service.getAvailability(
        'tenant-1',
        'restaurant-1',
        '2031-08-18',
        2,
        60,
      ),
    ).resolves.toEqual({
      date: '2031-08-18',
      partySize: 2,
      durationMinutes: 60,
      slots: [
        {
          tableId: 'table-1',
          tableName: 'Patio',
          zone: 'Exterior',
          capacity: 4,
          startsAt: '2031-08-18T18:00:00.000Z',
        },
      ],
    });

    const restaurantQuery = fixture.restaurantQueries[0] as {
      include: { openingHours: unknown };
    };
    const openingHours = restaurantQuery.include.openingHours as {
      orderBy: unknown[];
    };
    expect(Array.isArray(openingHours.orderBy)).toBe(true);
    expect(fixture.prismaOpeningHour.findMany).not.toHaveBeenCalled();
    const availabilityQuery = fixture.reservationQueries[0] as {
      where: {
        status: { in: ReservationStatus[] };
        tableId: { not: null };
      };
    };
    expect(availabilityQuery.where.status.in).toEqual([
      ReservationStatus.REQUESTED,
      ReservationStatus.CONFIRMED,
    ]);
    expect(availabilityQuery.where.tableId).toEqual({ not: null });
  });

  it.each([
    { label: 'date', date: 'not-a-date', partySize: 2, duration: 60 },
    { label: 'party size', date: '2031-08-18', partySize: 0, duration: 60 },
    { label: 'duration', date: '2031-08-18', partySize: 2, duration: 0 },
    { label: 'duration', date: '2031-08-18', partySize: 2, duration: 1 },
    {
      label: 'duration',
      date: '2031-08-18',
      partySize: 2,
      duration: 721,
    },
  ])(
    'rejects an invalid availability $label instead of returning no slots',
    async ({ date, partySize, duration }) => {
      const fixture = makeReadFixture();

      await expect(
        fixture.service.getAvailability(
          'tenant-1',
          'restaurant-1',
          date,
          partySize,
          duration,
        ),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
});

function makeFacadeFixture(status: ReservationStatus) {
  const reservation = {
    id: 'reservation-1',
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    status,
    startsAt: new Date('2031-08-18T23:00:00.000Z'),
  };
  const prismaReservation = {
    findFirst: jest.fn().mockResolvedValue(reservation),
    findMany: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    reservation: prismaReservation,
    restaurant: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'restaurant-1',
        tenantId: 'tenant-1',
        timezone: 'America/Guayaquil',
      }),
    },
  } as unknown as PrismaService;
  const application = {
    create: jest.fn().mockResolvedValue({
      kind: 'reserved',
      reservationId: reservation.id,
      tableId: 'table-1',
    }),
    confirm: jest.fn().mockResolvedValue(undefined),
    cancel: jest.fn().mockResolvedValue(undefined),
    updateDetails: jest.fn().mockResolvedValue({
      kind: 'reserved',
      reservationId: reservation.id,
      tableId: 'table-1',
    }),
    complete: jest.fn().mockResolvedValue(undefined),
    markNoShow: jest.fn().mockResolvedValue(undefined),
  };
  const domainEvents = { emitCommitted: jest.fn() };
  const service = new ReservationsService(
    prisma,
    {} as TablesService,
    application as unknown as ReservationApplicationService,
    domainEvents as unknown as DomainEventsService,
    new ReservationPolicyService(),
  );

  return { service, application, prismaReservation };
}

function makeReadFixture(
  overrides: {
    openingHours?: Array<{
      dayOfWeek: number;
      openTime: string;
      closeTime: string;
      enabled: boolean;
    }>;
    tables?: Array<{
      id: string;
      name: string;
      zone: string | null;
      capacity: number;
      isActive: boolean;
    }>;
    reservations?: Array<{
      tableId: string;
      startsAt: Date;
      durationMinutes: number;
    }>;
    timezone?: string;
  } = {},
) {
  const openingHours = overrides.openingHours ?? [];
  const tables = overrides.tables ?? [];
  const reservations = overrides.reservations ?? [];
  const restaurant = {
    id: 'restaurant-1',
    tenantId: 'tenant-1',
    timezone: overrides.timezone ?? 'America/Guayaquil',
    defaultDurationMinutes: 60,
    minimumLeadMinutes: 0,
    maxPartySize: 4,
    openingHours,
  };
  const reservationQueries: unknown[] = [];
  const restaurantQueries: unknown[] = [];
  const prismaReservation = {
    findMany: jest.fn().mockImplementation((query: unknown) => {
      reservationQueries.push(query);
      return Promise.resolve(reservations);
    }),
  };
  const prismaRestaurant = {
    findFirst: jest.fn().mockImplementation((query: unknown) => {
      restaurantQueries.push(query);
      return Promise.resolve(restaurant);
    }),
  };
  const prismaOpeningHour = { findMany: jest.fn().mockResolvedValue([]) };
  const prisma = {
    reservation: prismaReservation,
    restaurant: prismaRestaurant,
    table: { findMany: jest.fn().mockResolvedValue(tables) },
    openingHour: prismaOpeningHour,
  } as unknown as PrismaService;
  const service = new ReservationsService(
    prisma,
    {
      assertRestaurantInTenant: jest.fn().mockResolvedValue(restaurant),
    } as unknown as TablesService,
    {} as ReservationApplicationService,
    {} as DomainEventsService,
    new ReservationPolicyService(),
  );

  return {
    service,
    prismaReservation,
    prismaRestaurant,
    prismaOpeningHour,
    reservationQueries,
    restaurantQueries,
    policy: new ReservationPolicyService(),
  };
}

function typescriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return typescriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}
