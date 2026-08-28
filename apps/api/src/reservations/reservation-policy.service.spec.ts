import { BadRequestException } from '@nestjs/common';
import { ReservationPolicyService } from './reservation-policy.service';
import type { AlternativeRequest, RestaurantPolicy } from './reservation.types';

const restaurant: RestaurantPolicy = {
  timezone: 'America/Guayaquil',
  defaultDurationMinutes: 90,
  minimumLeadMinutes: 60,
  maxPartySize: 6,
  openingHours: [
    { dayOfWeek: 1, openTime: '12:00', closeTime: '16:00', enabled: true },
  ],
};

describe('ReservationPolicyService', () => {
  const policy = new ReservationPolicyService();
  const now = new Date('2026-08-17T15:00:00.000Z'); // Monday 10:00 in Guayaquil.
  const configuration = {
    ...restaurant,
    reminderHoursBefore: 2,
  };

  it('rejects an invalid IANA timezone in a complete configuration', () => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        timezone: 'Mars/Olympus_Mons',
      }),
    ).toThrow('timezone');
  });

  it('rejects an opening interval whose close is not after its open', () => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '18:00',
            closeTime: '12:00',
            enabled: true,
          },
        ],
      }),
    ).toThrow('after');
  });

  it('rejects overlapping enabled intervals on the same weekday', () => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '16:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '15:30',
            closeTime: '20:00',
            enabled: true,
          },
        ],
      }),
    ).toThrow('overlap');
  });

  it('accepts non-overlapping lunch and dinner intervals', () => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '15:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '18:00',
            closeTime: '22:00',
            enabled: true,
          },
        ],
      }),
    ).not.toThrow();
  });

  it.each([
    ['defaultDurationMinutes', 14],
    ['defaultDurationMinutes', 721],
    ['minimumLeadMinutes', -1],
    ['minimumLeadMinutes', 10_081],
    ['maxPartySize', 0],
    ['maxPartySize', 51],
    ['maxPartySize', 501],
    ['reminderHoursBefore', -1],
    ['reminderHoursBefore', 169],
    ['maxPartySize', 2.5],
  ] as const)('rejects an invalid bounded scalar %s=%s', (field, value) => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        [field]: value,
      }),
    ).toThrow(field);
  });

  it.each([
    { dayOfWeek: 7, openTime: '12:00', closeTime: '14:00', enabled: true },
    { dayOfWeek: 1, openTime: '8:00', closeTime: '14:00', enabled: true },
    { dayOfWeek: 1, openTime: '12:00', closeTime: '24:00', enabled: true },
  ])('rejects an invalid opening-hour value %#', (openingHour) => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        openingHours: [openingHour],
      }),
    ).toThrow(BadRequestException);
  });

  it('allows overlapping intervals when at most one interval is enabled', () => {
    expect(() =>
      policy.validateConfiguration({
        ...configuration,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '16:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '13:00',
            closeTime: '14:00',
            enabled: false,
          },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects a reservation in the past', () => {
    expect(() =>
      policy.validate({
        restaurant,
        startsAt: new Date('2026-08-17T14:59:00.000Z'),
        partySize: 2,
        now,
      }),
    ).toThrow(BadRequestException);
  });

  it('rejects a reservation inside the restaurant lead time', () => {
    expect(() =>
      policy.validate({
        restaurant,
        startsAt: new Date('2026-08-17T15:30:00.000Z'),
        partySize: 2,
        now,
      }),
    ).toThrow('lead time');
  });

  it('rejects a reservation outside its local opening interval', () => {
    expect(() =>
      policy.validate({
        restaurant,
        startsAt: new Date('2026-08-17T21:00:00.000Z'), // 16:00 local, closing boundary.
        partySize: 2,
        now,
      }),
    ).toThrow('opening hours');
  });

  it('rejects a party that exceeds the restaurant capacity policy', () => {
    expect(() =>
      policy.validate({
        restaurant,
        startsAt: new Date('2026-08-17T17:00:00.000Z'),
        partySize: 7,
        now,
      }),
    ).toThrow('maximum party size');
  });

  it('returns alternatives by earliest instant and then smallest adequate table', () => {
    const input: AlternativeRequest = {
      restaurant,
      requestedStartsAt: new Date('2026-08-17T17:00:00.000Z'), // 12:00 local.
      partySize: 2,
      tables: [
        { id: 'large', capacity: 6, isActive: true },
        { id: 'small-b', capacity: 2, isActive: true },
        { id: 'small-a', capacity: 2, isActive: true },
      ],
      occupied: [
        {
          tableId: 'small-a',
          startsAt: new Date('2026-08-17T17:00:00.000Z'),
          durationMinutes: 90,
        },
        {
          tableId: 'small-b',
          startsAt: new Date('2026-08-17T18:45:00.000Z'),
          durationMinutes: 90,
        },
      ],
      now,
      limit: 5,
    };

    expect(policy.alternatives(input)).toEqual([
      {
        startsAt: new Date('2026-08-17T17:00:00.000Z'),
        startsAtLocal: '2026-08-17T12:00',
        tableId: 'small-b',
        capacity: 2,
      },
      {
        startsAt: new Date('2026-08-17T17:00:00.000Z'),
        startsAtLocal: '2026-08-17T12:00',
        tableId: 'large',
        capacity: 6,
      },
      {
        startsAt: new Date('2026-08-17T17:30:00.000Z'),
        startsAtLocal: '2026-08-17T12:30',
        tableId: 'large',
        capacity: 6,
      },
      {
        startsAt: new Date('2026-08-17T18:00:00.000Z'),
        startsAtLocal: '2026-08-17T13:00',
        tableId: 'large',
        capacity: 6,
      },
      {
        startsAt: new Date('2026-08-17T18:30:00.000Z'),
        startsAtLocal: '2026-08-17T13:30',
        tableId: 'small-a',
        capacity: 2,
      },
    ]);
  });

  it('returns no alternatives when the caller asks for a zero-slot limit', () => {
    expect(
      policy.alternatives({
        restaurant,
        requestedStartsAt: new Date('2026-08-17T17:00:00.000Z'),
        partySize: 2,
        tables: [{ id: 'table-1', capacity: 2, isActive: true }],
        occupied: [],
        now,
        limit: 0,
      }),
    ).toEqual([]);
  });

  it('rejects an invalid party size instead of representing it as unavailable', () => {
    expect(() =>
      policy.alternatives({
        restaurant,
        requestedStartsAt: new Date('2026-08-17T17:00:00.000Z'),
        partySize: 0,
        tables: [{ id: 'table-1', capacity: 2, isActive: true }],
        occupied: [],
        now,
      }),
    ).toThrow('positive integer');
  });

  it('returns unique ordered slots when opening intervals overlap', () => {
    const overlappingRestaurant: RestaurantPolicy = {
      ...restaurant,
      openingHours: [
        { dayOfWeek: 1, openTime: '12:00', closeTime: '15:00', enabled: true },
        { dayOfWeek: 1, openTime: '12:30', closeTime: '16:00', enabled: true },
      ],
    };

    expect(
      policy.alternatives({
        restaurant: overlappingRestaurant,
        requestedStartsAt: new Date('2026-08-17T17:00:00.000Z'),
        partySize: 2,
        tables: [{ id: 'table-1', capacity: 2, isActive: true }],
        occupied: [],
        now,
        limit: 5,
      }),
    ).toEqual([
      {
        startsAt: new Date('2026-08-17T17:00:00.000Z'),
        startsAtLocal: '2026-08-17T12:00',
        tableId: 'table-1',
        capacity: 2,
      },
      {
        startsAt: new Date('2026-08-17T17:30:00.000Z'),
        startsAtLocal: '2026-08-17T12:30',
        tableId: 'table-1',
        capacity: 2,
      },
      {
        startsAt: new Date('2026-08-17T18:00:00.000Z'),
        startsAtLocal: '2026-08-17T13:00',
        tableId: 'table-1',
        capacity: 2,
      },
      {
        startsAt: new Date('2026-08-17T18:30:00.000Z'),
        startsAtLocal: '2026-08-17T13:30',
        tableId: 'table-1',
        capacity: 2,
      },
      {
        startsAt: new Date('2026-08-17T19:00:00.000Z'),
        startsAtLocal: '2026-08-17T14:00',
        tableId: 'table-1',
        capacity: 2,
      },
    ]);
  });
});
