import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('authentication sessions (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const registeredEmail = `auth-e2e-register-${testId}@example.com`;
  const loginEmail = `auth-e2e-login-${testId}@example.com`;
  const password = 'S3gura!para-e2e';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: Redis;
  const sessionKeys = new Set<string>();

  beforeAll(async () => {
    if (!process.env.REDIS_URL)
      throw new Error('REDIS_URL is required for auth e2e');
    if (!process.env.SESSION_SECRET) {
      throw new Error('SESSION_SECRET is required for auth e2e');
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
    await app.get(AuthService).register({
      email: loginEmail,
      password,
      tenantName: `Login Tenant ${testId}`,
    });
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { in: [registeredEmail, loginEmail] } },
      select: { id: true },
    });
    const userIds = users.map(({ id }) => id);
    if (userIds.length > 0) {
      await prisma.tenant.deleteMany({
        where: { memberships: { some: { userId: { in: userIds } } } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    if (sessionKeys.size > 0) await redis.del(...sessionKeys);
    redis.disconnect();
    await app.close();
  });

  it('registers an admin and issues the required secure cookie', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        email: registeredEmail,
        password,
        tenantName: `Register Tenant ${testId}`,
      })
      .expect(201);

    expect(response.body).toMatchObject({ role: 'ADMIN' });
    expectSessionCookie(response.headers['set-cookie']);
    trackSessionCookie(
      firstCookie(response.headers['set-cookie']),
      sessionKeys,
    );
  });

  it('logs in with an Argon2id password and issues the required secure cookie', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);

    expect(response.body).toMatchObject({ role: 'ADMIN' });
    expectSessionCookie(response.headers['set-cookie']);
    trackSessionCookie(
      firstCookie(response.headers['set-cookie']),
      sessionKeys,
    );
  });

  it('logs out, clears the cookie, and removes the server-side session', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);
    const cookie = firstCookie(login.headers['set-cookie']);
    trackSessionCookie(cookie, sessionKeys);
    const signedSessionId = cookie.split('=', 2)[1];
    const sessionId = signedSessionId.split('.', 1)[0];
    await expect(
      redis.get(`auth:session:${sessionId}`),
    ).resolves.not.toBeNull();

    const logout = await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .expect(201);

    const clearingCookie = firstCookie(logout.headers['set-cookie']);
    expect(clearingCookie).toContain('session=;');
    expect(clearingCookie).toContain('Path=/');
    expect(clearingCookie).toContain('HttpOnly');
    expect(clearingCookie).toContain('Secure');
    expect(clearingCookie).toContain('SameSite=Lax');
    await expect(redis.get(`auth:session:${sessionId}`)).resolves.toBeNull();
  });

  it('rejects ambiguous membership without selecting a tenant or creating a session', async () => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: loginEmail },
    });
    await prisma.tenant.create({
      data: {
        name: `Ambiguous Tenant ${testId}`,
        slug: `auth-ambiguous-${testId}`,
        memberships: {
          create: { userId: user.id, role: 'STAFF' },
        },
      },
    });
    const sessionKeysBefore = await sessionKeysForUser(redis, user.id);
    const loginAuditsBefore = await prisma.auditEvent.count({
      where: { actorUserId: user.id, action: 'AUTH_LOGIN' },
    });

    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(401);

    expect(response.headers['set-cookie']).toBeUndefined();
    const sessionKeysAfter = await sessionKeysForUser(redis, user.id);
    expect(sessionKeysAfter).toEqual(sessionKeysBefore);
    await expect(
      prisma.auditEvent.count({
        where: { actorUserId: user.id, action: 'AUTH_LOGIN' },
      }),
    ).resolves.toBe(loginAuditsBefore);
  });
});

function expectSessionCookie(value: string[] | string | undefined): void {
  const cookie = firstCookie(value);
  expect(cookie).toMatch(/^session=[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43};/);
  expect(cookie).toContain('Path=/');
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('Secure');
  expect(cookie).toContain('SameSite=Lax');
}

function firstCookie(value: string[] | string | undefined): string {
  if (!value) throw new Error('Expected Set-Cookie header');
  return Array.isArray(value) ? value[0] : value;
}

function trackSessionCookie(cookie: string, sessionKeys: Set<string>): void {
  const signedSessionId = cookie.split('=', 2)[1];
  const sessionId = signedSessionId.split('.', 1)[0];
  sessionKeys.add(`auth:session:${sessionId}`);
}

async function sessionKeysForUser(
  redis: Redis,
  userId: string,
): Promise<string[]> {
  const keys = await redis.keys('auth:session:*');
  if (keys.length === 0) return [];
  const sessions = await redis.mget(...keys);
  return keys
    .filter((key, index) => {
      const serialized = sessions[index];
      if (!serialized) return false;
      try {
        return (
          (JSON.parse(serialized) as { userId?: unknown }).userId === userId
        );
      } catch {
        return false;
      }
    })
    .sort();
}
