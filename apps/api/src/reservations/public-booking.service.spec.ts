/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- in-memory async doubles preserve service contracts and are asserted directly. */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Channel } from '@prisma/client';
import {
  IdempotencyKeyReusedError,
  IdempotencyService,
} from '../common/idempotency.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReservationApplicationService } from './reservation-application.service';
import { ReservationsService } from './reservations.service';
import { PublicBookingService } from './public-booking.service';

const restaurant = {
  id: 'restaurant-1',
  tenantId: 'tenant-1',
  bookingSlug: 'casa-ana',
  name: 'Casa Ana',
  timezone: 'America/Guayaquil',
  defaultDurationMinutes: 90,
  maxPartySize: 12,
};

describe('PublicBookingService', () => {
  it('only exposes the public restaurant profile for its booking slug', async () => {
    const fixture = makeFixture();

    await expect(fixture.service.getRestaurant('casa-ana')).resolves.toEqual({
      slug: 'casa-ana',
      name: 'Casa Ana',
      timezone: 'America/Guayaquil',
      defaultDurationMinutes: 90,
      maxPartySize: 12,
    });
    await expect(
      fixture.service.getRestaurant('missing'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uses the internal availability service but strips table identifiers', async () => {
    const fixture = makeFixture();

    await expect(
      fixture.service.getAvailability('casa-ana', '2031-08-18', 2),
    ).resolves.toEqual({
      date: '2031-08-18',
      partySize: 2,
      durationMinutes: 90,
      slots: [
        {
          startsAt: '2031-08-18T18:00:00.000Z',
          durationMinutes: 90,
        },
      ],
    });
    expect(fixture.reservations.getAvailability).toHaveBeenCalledWith(
      'tenant-1',
      'restaurant-1',
      '2031-08-18',
      2,
      undefined,
    );
  });

  it('creates a requested web reservation through the transaction-owned application service', async () => {
    const fixture = makeFixture();

    await expect(
      fixture.service.create('casa-ana', 'request-1', {
        name: 'Ana Guest',
        phone: '+593999999999',
        email: 'ana@example.com',
        startsAtLocal: '2031-08-18T13:00',
        partySize: 2,
      }),
    ).resolves.toEqual({
      status: 201,
      body: { reservationId: 'reservation-1', status: 'REQUESTED' },
    });
    expect(fixture.application.createInTransaction).toHaveBeenCalledWith(
      fixture.transaction,
      expect.objectContaining({
        tenantId: 'tenant-1',
        restaurantId: 'restaurant-1',
        channel: Channel.WEB,
        startsAtLocal: '2031-08-18T13:00',
      }),
      expect.objectContaining({ auditAction: 'PUBLIC_RESERVATION_CREATED' }),
    );
  });

  it('returns safe alternatives instead of confirming an unavailable booking', async () => {
    const fixture = makeFixture({
      createResult: {
        kind: 'alternatives',
        slots: [
          {
            tableId: 'private-table-id',
            startsAt: new Date('2031-08-18T19:00:00.000Z'),
          },
          {
            tableId: 'second-private-table-id',
            startsAt: new Date('2031-08-18T19:00:00.000Z'),
          },
        ],
      },
    });

    await expect(
      fixture.service.create('casa-ana', 'request-1', {
        name: 'Ana Guest',
        phone: '+593999999999',
        startsAtLocal: '2031-08-18T13:00',
        partySize: 2,
      }),
    ).resolves.toEqual({
      status: 409,
      body: {
        error: 'NO_AVAILABILITY',
        alternatives: [
          {
            startsAt: '2031-08-18T19:00:00.000Z',
            durationMinutes: 90,
          },
        ],
      },
    });
  });

  it('rejects a reused key with a different canonical public request', async () => {
    const fixture = makeFixture({
      idempotencyError: new IdempotencyKeyReusedError(),
    });

    await expect(
      fixture.service.create('casa-ana', 'request-1', {
        name: 'Ana Guest',
        phone: '+593999999999',
        startsAtLocal: '2031-08-18T13:00',
        partySize: 2,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

function makeFixture(
  overrides: {
    createResult?: unknown;
    idempotencyError?: Error;
  } = {},
) {
  const transaction = {};
  const prisma = {
    restaurant: {
      findUnique: jest.fn(
        async ({ where }: { where: { bookingSlug: string } }) =>
          where.bookingSlug === restaurant.bookingSlug ? restaurant : null,
      ),
    },
  } as unknown as PrismaService;
  const reservations = {
    getAvailability: jest.fn().mockResolvedValue({
      date: '2031-08-18',
      partySize: 2,
      durationMinutes: 90,
      slots: [
        {
          tableId: 'private-table-id',
          tableName: 'Mesa privada',
          zone: 'Salon',
          capacity: 2,
          startsAt: '2031-08-18T18:00:00.000Z',
        },
        {
          tableId: 'second-private-table-id',
          tableName: 'Mesa privada 2',
          zone: 'Salon',
          capacity: 4,
          startsAt: '2031-08-18T18:00:00.000Z',
        },
      ],
    }),
  } as unknown as ReservationsService;
  const application = {
    createInTransaction: jest.fn().mockResolvedValue(
      overrides.createResult ?? {
        kind: 'reserved',
        reservationId: 'reservation-1',
        tableId: 'private-table-id',
      },
    ),
  } as unknown as ReservationApplicationService;
  const idempotency = {
    execute: jest.fn(
      async (input: { execute: (tx: unknown) => Promise<unknown> }) => {
        if (overrides.idempotencyError) throw overrides.idempotencyError;
        const response = (await input.execute(transaction)) as {
          status: number;
          body: Record<string, unknown>;
        };
        return { ...response, kind: 'created', reservationId: 'reservation-1' };
      },
    ),
  } as unknown as IdempotencyService;
  return {
    service: new PublicBookingService(
      prisma,
      reservations,
      application,
      idempotency,
    ),
    reservations,
    application,
    transaction,
  };
}
