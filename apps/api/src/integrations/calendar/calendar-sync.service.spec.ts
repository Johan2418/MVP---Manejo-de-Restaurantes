import { IntegrationProvider, IntegrationStatus, Prisma } from '@prisma/client';
import { CalendarSyncService } from './calendar-sync.service';
import { CalendarEvent, CalendarSyncContext } from './calendar.adapter';
import { CredentialVaultError } from '../provider-credential-vault.service';

describe('CalendarSyncService credential boundary', () => {
  const integration = {
    id: 'integration-a',
    tenantId: 'tenant-a',
    restaurantId: 'restaurant-a',
    provider: IntegrationProvider.GOOGLE_CALENDAR,
    status: IntegrationStatus.CONNECTED,
    credentials: null,
    encryptedCredentials: Buffer.from('encrypted-token'),
    credentialsKeyVersion: 1,
    config: { calendarId: 'primary' },
  };

  it('writes a refreshed Google token as ciphertext and never restores plaintext credentials', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const adapter = {
      refreshIfExpired: jest.fn().mockResolvedValue({
        accessToken: 'fresh-access-token',
        refreshToken: 'refresh-token',
      }),
      upsertEvent: jest.fn(),
      listEvents: jest.fn().mockResolvedValue([]),
    };
    const vault = {
      open: jest.fn().mockReturnValue({
        accessToken: 'old-access-token',
        refreshToken: 'refresh-token',
      }),
      seal: jest.fn().mockReturnValue({
        encryptedCredentials: Buffer.from('fresh-ciphertext'),
        credentialsKeyVersion: 1,
      }),
    };
    const service = new CalendarSyncService(
      {
        integration: {
          findFirst: jest.fn().mockResolvedValue(integration),
          update,
        },
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
        reservation: { findMany: jest.fn().mockResolvedValue([]) },
      } as never,
      { get: jest.fn().mockReturnValue(adapter) } as never,
      {} as never,
      vault as never,
    );

    await service.syncRestaurant(integration.restaurantId);

    expect(vault.open).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: integration.tenantId,
        restaurantId: integration.restaurantId,
        provider: integration.provider,
      }),
      {
        encryptedCredentials: integration.encryptedCredentials,
        credentialsKeyVersion: 1,
      },
    );
    expect(vault.seal).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accessToken: 'fresh-access-token' }),
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: integration.id },
      data: {
        credentials: Prisma.JsonNull,
        encryptedCredentials: Buffer.from('fresh-ciphertext'),
        credentialsKeyVersion: 1,
      },
    });
  });

  it('disconnects an unreadable encrypted record before any provider request', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const adapters = { get: jest.fn() };
    const vault = {
      open: jest.fn(() => {
        throw new CredentialVaultError();
      }),
    };
    const service = new CalendarSyncService(
      {
        integration: {
          findFirst: jest.fn().mockResolvedValue(integration),
          update,
        },
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
      } as never,
      adapters as never,
      {} as never,
      vault as never,
    );

    await expect(
      service.syncRestaurant(integration.restaurantId),
    ).rejects.toThrow(CredentialVaultError);

    expect(adapters.get).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.DISCONNECTED,
        credentials: Prisma.JsonNull,
        encryptedCredentials: null,
        credentialsKeyVersion: null,
        lastError:
          'Provider credentials cannot be decrypted. Reconnect the provider.',
      },
    });
  });

  it('treats Google Calendar as an outbound mirror and never reads provider events', async () => {
    const upsert = jest.fn().mockResolvedValue({ id: 'google-event-a' });
    const listEvents = jest.fn();
    const createRecord = jest.fn().mockResolvedValue({ id: 'record-a' });
    const completeClaim = jest.fn().mockResolvedValue({ count: 1 });
    const now = new Date(Date.now() + 60 * 60_000);
    const service = new CalendarSyncService(
      {
        integration: {
          findFirst: jest.fn().mockResolvedValue(integration),
          update: jest.fn().mockResolvedValue(undefined),
        },
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
        reservation: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'reservation-a',
              tenantId: 'tenant-a',
              restaurantId: 'restaurant-a',
              startsAt: now,
              durationMinutes: 90,
              partySize: 2,
              status: 'CONFIRMED',
              guestId: 'guest-a',
              guest: { name: 'Ana', phone: '+593999999999' },
              customerNotes: null,
            },
          ]),
        },
        externalSyncRecord: {
          findUnique: jest.fn(),
          create: createRecord,
          updateMany: completeClaim,
          deleteMany: jest.fn(),
        },
      } as never,
      {
        get: jest.fn().mockReturnValue({
          refreshIfExpired: jest.fn().mockResolvedValue({
            accessToken: 'access-token',
          }),
          upsertEvent: upsert,
          listEvents,
        }),
      } as never,
      { transition: jest.fn(), update: jest.fn() } as never,
      {
        open: jest.fn().mockReturnValue({ accessToken: 'access-token' }),
        seal: jest.fn(),
      } as never,
    );

    const result = await service.syncRestaurant('restaurant-a');

    expect(result).toEqual({ pushed: 1, pulled: 0, deleted: 0 });
    expect(listEvents).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(AbortSignal),
    );
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(completeClaim).toHaveBeenCalledTimes(1);
  });

  it('deletes a cancelled reservation from Google using only its persisted outbound mapping', async () => {
    const deleteEvent = jest.fn().mockResolvedValue(undefined);
    const deleteRecord = jest.fn().mockResolvedValue(undefined);
    const service = new CalendarSyncService(
      {
        integration: {
          findFirst: jest.fn().mockResolvedValue(integration),
          update: jest.fn().mockResolvedValue(undefined),
        },
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
        reservation: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'reservation-a',
              tenantId: 'tenant-a',
              restaurantId: 'restaurant-a',
              startsAt: new Date(Date.now() + 60 * 60_000),
              durationMinutes: 90,
              partySize: 2,
              status: 'CANCELLED',
              guestId: 'guest-a',
              guest: { name: 'Ana', phone: '+593999999999' },
              customerNotes: null,
            },
          ]),
        },
        externalSyncRecord: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'record-a',
            externalId: 'google-event-a',
          }),
          delete: deleteRecord,
        },
      } as never,
      {
        get: jest.fn().mockReturnValue({
          refreshIfExpired: jest.fn().mockResolvedValue({
            accessToken: 'access-token',
          }),
          deleteEvent,
          listEvents: jest.fn(),
        }),
      } as never,
      { transition: jest.fn(), update: jest.fn() } as never,
      {
        open: jest.fn().mockReturnValue({ accessToken: 'access-token' }),
        seal: jest.fn(),
      } as never,
    );

    const result = await service.syncRestaurant('restaurant-a');

    expect(result).toEqual({ pushed: 0, pulled: 0, deleted: 1 });
    expect(deleteEvent).toHaveBeenCalledWith(
      expect.anything(),
      'google-event-a',
    );
    expect(deleteRecord).toHaveBeenCalledWith({ where: { id: 'record-a' } });
  });

  it('claims an unmapped reservation before calling Google so concurrent syncs create one event', async () => {
    type SyncRecord = {
      id: string;
      aggregateId: string;
      syncLeaseToken?: string | null;
      syncLeaseExpiresAt?: Date | null;
      [field: string]: unknown;
    };
    type CreateArgs = { data: SyncRecord };
    type UpdateManyArgs = {
      where: { syncLeaseToken?: string; OR?: unknown[] };
      data: Partial<SyncRecord>;
    };
    type UpsertArgs = { create: SyncRecord; update: Partial<SyncRecord> };

    const records = new Map<string, SyncRecord>();
    const upsertEvent = jest.fn().mockResolvedValue({ id: 'google-event-a' });
    const findUnique = jest.fn(() =>
      Promise.resolve(records.get('reservation-a') ?? null),
    );
    const create = jest.fn(({ data }: CreateArgs) => {
      if (records.has(data.aggregateId)) {
        const error = new Error('unique constraint');
        Object.assign(error, { code: 'P2002' });
        return Promise.reject(error);
      }
      records.set(data.aggregateId, { ...data, id: 'record-a' });
      return Promise.resolve(records.get(data.aggregateId));
    });
    const updateMany = jest.fn(({ where, data }: UpdateManyArgs) => {
      const record = records.get('reservation-a');
      if (!record) return Promise.resolve({ count: 0 });
      if (
        where.syncLeaseToken &&
        record.syncLeaseToken !== where.syncLeaseToken
      ) {
        return Promise.resolve({ count: 0 });
      }
      if (where.OR && record.syncLeaseToken) {
        return Promise.resolve({ count: 0 });
      }
      records.set('reservation-a', { ...record, ...data });
      return Promise.resolve({ count: 1 });
    });
    const upsert = jest.fn(({ create: createData, update }: UpsertArgs) => {
      const current = records.get(createData.aggregateId);
      records.set(
        createData.aggregateId,
        current ? { ...current, ...update } : createData,
      );
      return Promise.resolve(records.get(createData.aggregateId));
    });
    const reservation = {
      id: 'reservation-a',
      tenantId: 'tenant-a',
      restaurantId: 'restaurant-a',
      startsAt: new Date(Date.now() + 60 * 60_000),
      durationMinutes: 90,
      partySize: 2,
      status: 'CONFIRMED',
      guestId: 'guest-a',
      guest: { name: 'Ana', phone: '+593999999999' },
      customerNotes: null,
    };
    const service = new CalendarSyncService(
      {
        integration: {
          findFirst: jest.fn().mockResolvedValue(integration),
          update: jest.fn().mockResolvedValue(undefined),
        },
        restaurant: {
          findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
        reservation: { findMany: jest.fn().mockResolvedValue([reservation]) },
        externalSyncRecord: { findUnique, create, updateMany, upsert },
      } as never,
      {
        get: jest.fn().mockReturnValue({
          refreshIfExpired: jest.fn().mockResolvedValue({
            accessToken: 'access-token',
          }),
          upsertEvent,
        }),
      } as never,
      {} as never,
      {
        open: jest.fn().mockReturnValue({ accessToken: 'access-token' }),
        seal: jest.fn(),
      } as never,
    );

    const results = await Promise.all([
      service.syncRestaurant('restaurant-a'),
      service.syncRestaurant('restaurant-a'),
    ]);

    expect(results).toContainEqual({ pushed: 1, pulled: 0, deleted: 0 });
    expect(results).toContainEqual({ pushed: 0, pulled: 0, deleted: 0 });
    expect(upsertEvent).toHaveBeenCalledTimes(1);
  });

  it('aborts a slow provider request before its outbound lease can expire', async () => {
    jest.useFakeTimers();
    const upsertEvent = jest.fn(
      (
        _ctx: CalendarSyncContext,
        _event: CalendarEvent,
        signal?: AbortSignal,
      ) =>
        new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const service = new CalendarSyncService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const privateService = service as unknown as {
      upsertEventWithinLease(
        adapter: { upsertEvent: typeof upsertEvent },
        ctx: CalendarSyncContext,
        event: CalendarEvent,
      ): Promise<CalendarEvent>;
    };
    const pending = privateService.upsertEventWithinLease(
      { upsertEvent },
      { credentials: { accessToken: 'token' }, config: {} },
      {
        summary: 'Reserva',
        start: { dateTime: '2026-08-26T19:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-08-26T20:30:00Z', timeZone: 'UTC' },
        status: 'confirmed',
      },
    );

    const rejection = expect(pending).rejects.toThrow(
      'Google Calendar request timed out before the sync lease expired.',
    );
    await jest.advanceTimersByTimeAsync(60_000);
    await rejection;
    expect(upsertEvent.mock.calls[0]?.[2]?.aborted).toBe(true);
    jest.useRealTimers();
  });
});
