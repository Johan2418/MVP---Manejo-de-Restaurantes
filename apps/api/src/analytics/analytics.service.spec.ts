import { ReservationStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AnalyticsService } from './analytics.service';

/**
 * La previsión de ocupación agrupa por día local del restaurante. Con la API
 * corriendo en UTC y el restaurante en Ecuador (UTC-5), una reserva de las
 * 21:00 locales cae al día siguiente en UTC: agruparla por la fecha del
 * servidor la movería de día en el informe.
 */
/** Forma de los `findMany` que emite el servicio, para leerlos con tipos. */
interface ReservationQuery {
  where: {
    status: { in: ReservationStatus[] };
    startsAt?: { gte: Date; lt: Date };
  };
  select: { startsAt?: true; partySize?: true };
}

function queriesOf(findMany: jest.Mock): ReservationQuery[] {
  return findMany.mock.calls.map(
    (call: unknown[]) => call[0] as ReservationQuery,
  );
}

describe('AnalyticsService occupancy buckets', () => {
  const timezone = 'America/Guayaquil';
  // 2031-08-20 10:00 local (15:00 UTC).
  const now = new Date('2031-08-20T15:00:00.000Z');

  beforeAll(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] }).setSystemTime(now);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  function createService(
    reservations: Array<{ startsAt: string; partySize: number }>,
  ) {
    const findMany = jest.fn().mockResolvedValue(
      reservations.map((reservation) => ({
        startsAt: new Date(reservation.startsAt),
        partySize: reservation.partySize,
      })),
    );
    const prisma = {
      restaurant: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'restaurant-1', timezone }),
      },
      table: {
        findMany: jest.fn().mockResolvedValue([{ capacity: 10 }]),
      },
      reservation: { findMany },
      conversation: { groupBy: jest.fn().mockResolvedValue([]) },
    };
    return {
      service: new AnalyticsService(prisma as unknown as PrismaService),
      findMany,
      restaurantFindFirst: prisma.restaurant.findFirst,
    };
  }

  it('buckets a late local evening reservation into its local day', async () => {
    // 2031-08-20 21:00 local == 2031-08-21 02:00 UTC.
    const { service } = createService([
      { startsAt: '2031-08-21T02:00:00.000Z', partySize: 4 },
    ]);

    const overview = await service.overview('tenant-1', 'restaurant-1', 3);

    expect(overview.occupancy.map((day) => day.date)).toEqual([
      '2031-08-20',
      '2031-08-21',
      '2031-08-22',
    ]);
    const [firstDay, secondDay] = overview.occupancy;
    expect(firstDay).toMatchObject({ count: 1, covers: 4, occupancyPct: 40 });
    expect(secondDay).toMatchObject({ count: 0, covers: 0 });
  });

  it('reads the whole horizon in a single query instead of one per day', async () => {
    const { service, findMany } = createService([]);

    await service.overview('tenant-1', 'restaurant-1', 30);

    // 1 consulta del horizonte + canales + hoy + próximas: nunca una por día.
    const horizonQueries = queriesOf(findMany).filter(
      (query) => query.select.startsAt === true,
    );
    expect(horizonQueries).toHaveLength(1);
    expect(findMany.mock.calls.length).toBeLessThan(30);
  });

  it('counts only today in the daily metric, in restaurant local time', async () => {
    const { service, findMany } = createService([]);

    await service.overview('tenant-1', 'restaurant-1', 1);

    const dayWindow = queriesOf(findMany).find(
      (query) =>
        query.select.startsAt === undefined &&
        query.where.startsAt !== undefined,
    );

    // 00:00 y 24:00 locales de Guayaquil son 05:00 UTC del día y del siguiente.
    expect(dayWindow?.where.startsAt?.gte.toISOString()).toBe(
      '2031-08-20T05:00:00.000Z',
    );
    expect(dayWindow?.where.startsAt?.lt.toISOString()).toBe(
      '2031-08-21T05:00:00.000Z',
    );
  });

  it('rejects a restaurant outside the tenant', async () => {
    const { service, restaurantFindFirst } = createService([]);
    restaurantFindFirst.mockResolvedValueOnce(null);

    await expect(
      service.overview('tenant-otro', 'restaurant-1'),
    ).rejects.toThrow(/no encontrado/);
  });

  it('keeps reservation status filtering to active ones', async () => {
    const { service, findMany } = createService([]);

    await service.overview('tenant-1', 'restaurant-1', 2);

    const horizonQuery = queriesOf(findMany).find(
      (query) => query.select.startsAt === true,
    );
    const statuses = horizonQuery?.where.status.in ?? [];
    expect(statuses).toContain(ReservationStatus.CONFIRMED);
    expect(statuses).not.toContain(ReservationStatus.CANCELLED);
  });
});
