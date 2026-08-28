import { createPilotTestEnv } from './test-environment';

describe('createPilotTestEnv', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalRedisUrl = process.env.REDIS_URL;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;

    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  });

  it('preserves dynamically injected service URLs for runtime e2e', () => {
    process.env.DATABASE_URL =
      'postgresql://reservas:reservas@127.0.0.1:49153/reservas_test?schema=public';
    process.env.REDIS_URL = 'redis://127.0.0.1:49154';

    expect(createPilotTestEnv()).toMatchObject({
      DATABASE_URL:
        'postgresql://reservas:reservas@127.0.0.1:49153/reservas_test?schema=public',
      REDIS_URL: 'redis://127.0.0.1:49154',
    });
  });
});
