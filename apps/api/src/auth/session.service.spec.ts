import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { UserRole } from '../prisma/prisma-types';
import { SessionService } from './session.service';

describe('SessionService', () => {
  const redisUrl = process.env.REDIS_URL;
  const secret =
    'unit-session-secret-that-is-longer-than-thirty-two-characters';
  const principal = {
    userId: 'user-unit',
    tenantId: 'tenant-unit',
    role: UserRole.STAFF,
  };
  let redis: Redis;
  let service: SessionService;

  beforeAll(() => {
    if (!redisUrl) throw new Error('REDIS_URL is required for session tests');
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
    service = new SessionService(
      new ConfigService({ REDIS_URL: redisUrl, SESSION_SECRET: secret }),
    );
  });

  afterEach(async () => {
    const keys = await redis.keys('auth:session:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(() => {
    service.onModuleDestroy();
    redis.disconnect();
  });

  it('persists only an opaque random session id and the principal in Redis', async () => {
    const created = await service.create(principal);
    const second = await service.create(principal);

    expect(created.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.sessionId).not.toBe(created.sessionId);
    expect(created.signedSessionId).toMatch(
      new RegExp(`^${created.sessionId}\\.[A-Za-z0-9_-]{43}$`),
    );
    expect(created.signedSessionId).not.toContain(principal.userId);
    await expect(redis.get(`auth:session:${created.sessionId}`)).resolves.toBe(
      JSON.stringify(principal),
    );
    await expect(
      redis.ttl(`auth:session:${created.sessionId}`),
    ).resolves.toBeGreaterThan(0);
    await expect(service.resolve(created.signedSessionId)).resolves.toEqual(
      principal,
    );
  });

  it('rejects a signed cookie whose HMAC has been tampered with', async () => {
    const created = await service.create(principal);
    const tampered = `${created.signedSessionId.slice(0, -1)}${
      created.signedSessionId.endsWith('a') ? 'b' : 'a'
    }`;

    await expect(service.resolve(tampered)).resolves.toBeNull();
  });

  it('invalidates a session on logout', async () => {
    const created = await service.create(principal);

    await service.destroy(created.sessionId);

    await expect(service.resolve(created.signedSessionId)).resolves.toBeNull();
    await expect(
      redis.get(`auth:session:${created.sessionId}`),
    ).resolves.toBeNull();
  });
});
