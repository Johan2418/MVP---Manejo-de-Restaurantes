import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleOAuthStateService } from './google-oauth-state.service';

describe('GoogleOAuthStateService', () => {
  const context = {
    tenantId: 'tenant-a',
    restaurantId: 'restaurant-a',
    userId: 'admin-a',
  };

  interface StoredState {
    id: string;
    stateHash: string;
    purpose: string;
    tenantId: string;
    restaurantId: string;
    userId: string;
    expiresAt: Date;
    consumedAt: Date | null;
  }

  type StateCreateData = Omit<StoredState, 'id' | 'consumedAt'>;

  function createStore() {
    const records = new Map<string, StoredState>();
    return {
      create: jest.fn(({ data }: { data: StateCreateData }) => {
        records.set(data.stateHash, {
          id: `state-${records.size + 1}`,
          ...data,
          consumedAt: null,
        });
        return Promise.resolve();
      }),
      findUnique: jest.fn(({ where }: { where: { stateHash: string } }) => {
        const record = records.get(where.stateHash);
        return Promise.resolve(record ? { ...record } : null);
      }),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string; purpose: string };
          data: { consumedAt: Date };
        }) => {
          const record = [...records.values()].find(
            (candidate) => candidate.id === where.id,
          );
          if (
            !record ||
            record.consumedAt !== null ||
            record.expiresAt <= new Date() ||
            record.purpose !== where.purpose
          ) {
            return Promise.resolve({ count: 0 });
          }
          record.consumedAt = data.consumedAt;
          return Promise.resolve({ count: 1 });
        },
      ),
      records,
    };
  }

  function createService(
    store = createStore(),
    secret = 'oauth-state-secret-that-is-at-least-32-bytes',
  ) {
    return {
      store,
      service: new GoogleOAuthStateService(
        { googleOAuthState: store } as never,
        new ConfigService({ GOOGLE_OAUTH_STATE_SECRET: secret }),
      ),
    };
  }

  it('persists only a hash and allows a state to survive a service reload', async () => {
    const { service, store } = createService();
    const state = await service.issue(context);
    const persisted = [...store.records.values()][0];

    expect(state).not.toContain(context.tenantId);
    expect(persisted).toMatchObject(context);
    expect(persisted.stateHash).not.toBe(state);

    const reloaded = new GoogleOAuthStateService(
      { googleOAuthState: store } as never,
      new ConfigService({
        GOOGLE_OAUTH_STATE_SECRET:
          'oauth-state-secret-that-is-at-least-32-bytes',
      }),
    );
    await expect(reloaded.consume(state)).resolves.toEqual(context);
  });

  it('rejects tampered, expired, and replayed state', async () => {
    const { service, store } = createService();
    const state = await service.issue(context);
    const tampered = `${state.slice(0, -1)}${state.endsWith('a') ? 'b' : 'a'}`;

    await expect(service.consume(tampered)).rejects.toThrow(
      BadRequestException,
    );
    expect(store.updateMany).not.toHaveBeenCalled();

    const persisted = [...store.records.values()][0];
    persisted.expiresAt = new Date(Date.now() - 1);
    await expect(service.consume(state)).rejects.toThrow(BadRequestException);

    persisted.expiresAt = new Date(Date.now() + 60_000);
    await expect(service.consume(state)).resolves.toEqual(context);
    await expect(service.consume(state)).rejects.toThrow(BadRequestException);
  });

  it('atomically lets exactly one concurrent callback consume a state', async () => {
    const { service } = createService();
    const state = await service.issue(context);

    const attempts = await Promise.allSettled([
      service.consume(state),
      service.consume(state),
    ]);

    expect(
      attempts.filter((attempt) => attempt.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      attempts.filter((attempt) => attempt.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('rejects a state signing secret shorter than 32 bytes', async () => {
    const { service } = createService(createStore(), 'too-short');

    await expect(service.issue(context)).rejects.toThrow(
      'GOOGLE_OAUTH_STATE_SECRET must contain at least 32 bytes',
    );
  });
});
