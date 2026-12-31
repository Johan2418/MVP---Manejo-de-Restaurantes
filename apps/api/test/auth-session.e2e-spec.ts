import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';

interface TestMembership {
  tenantId: string;
  tenantName: string;
  role: string;
}

interface TestIdentity {
  principal: { userId: string; tenantId: string; role: string };
  memberships: TestMembership[];
}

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

    expect(response.body).toMatchObject({ principal: { role: 'ADMIN' } });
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

    expect(response.body).toMatchObject({ principal: { role: 'ADMIN' } });
    expectSessionCookie(response.headers['set-cookie']);
    trackSessionCookie(
      firstCookie(response.headers['set-cookie']),
      sessionKeys,
    );
  });

  it('rejects /api/auth/me without a session and returns the identity with one', async () => {
    await request(app.getHttpServer()).get('/api/auth/me').expect(401);

    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);
    const cookie = firstCookie(login.headers['set-cookie']);
    trackSessionCookie(cookie, sessionKeys);

    const me = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', cookie)
      .expect(200);

    const loginIdentity = readIdentity(login.body);
    const meIdentity = readIdentity(me.body);
    expect(meIdentity.principal).toEqual(loginIdentity.principal);
    expect(meIdentity.memberships).toEqual(loginIdentity.memberships);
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

  it('rejects cross-site writes and keeps the session alive', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);
    const cookie = login.headers['set-cookie'][0].split(';', 1)[0];
    sessionKeys.add(`session:${cookie.split('=', 2)[1].split('.', 1)[0]}`);
    const { tenantId } = (login.body as TestIdentity).principal;
    const trusted = 'http://localhost:3000';

    for (const origin of ['https://attacker.example', 'null']) {
      await request(app.getHttpServer())
        .post('/api/auth/tenant')
        .set('Cookie', cookie)
        .set('Origin', origin)
        .type('form')
        .send({ tenantId })
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/auth/logout')
        .set('Cookie', cookie)
        .set('Origin', origin)
        .expect(403);
      const forcedLogin = await request(app.getHttpServer())
        .post('/api/auth/login')
        .set('Origin', origin)
        .type('form')
        .send({ email: loginEmail, password })
        .expect(403);
      expect(forcedLogin.headers['set-cookie']).toBeUndefined();
      const forcedEmail = `forced-${Date.now()}@example.com`;
      await request(app.getHttpServer())
        .post('/api/auth/register')
        .set('Origin', origin)
        .send({ email: forcedEmail, password, tenantName: 'Forced' })
        .expect(403);
    }

    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('Origin', trusted)
      .expect(201);
  });

  it('logs in a multi-tenant user and lists every membership', async () => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: loginEmail },
    });
    const secondary = await prisma.tenant.create({
      data: {
        name: `Secondary Tenant ${testId}`,
        slug: `auth-secondary-${testId}`,
        memberships: {
          create: { userId: user.id, role: 'STAFF' },
        },
      },
    });

    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);
    trackSessionCookie(
      firstCookie(response.headers['set-cookie']),
      sessionKeys,
    );

    // El tenant activo sigue siendo el original; el segundo solo se ofrece.
    const identity = readIdentity(response.body);
    expect(identity.principal.tenantId).not.toBe(secondary.id);
    expect(identity.principal.role).toBe('ADMIN');
    expect(identity.memberships).toHaveLength(2);
    expect(identity.memberships).toContainEqual({
      tenantId: secondary.id,
      tenantName: `Secondary Tenant ${testId}`,
      role: 'STAFF',
    });
  });

  it('rotates the session when switching tenant and refuses foreign tenants', async () => {
    const secondary = await prisma.tenant.findUniqueOrThrow({
      where: { slug: `auth-secondary-${testId}` },
    });
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: loginEmail, password })
      .expect(201);
    const cookie = firstCookie(login.headers['set-cookie']);
    trackSessionCookie(cookie, sessionKeys);
    const previousSessionId = cookie.split('=', 2)[1].split('.', 1)[0];

    const switched = await request(app.getHttpServer())
      .post('/api/auth/tenant')
      .set('Cookie', cookie)
      .send({ tenantId: secondary.id })
      .expect(201);

    const nextCookie = firstCookie(switched.headers['set-cookie']);
    trackSessionCookie(nextCookie, sessionKeys);
    expect(readIdentity(switched.body).principal).toEqual({
      userId: readIdentity(login.body).principal.userId,
      tenantId: secondary.id,
      role: 'STAFF',
    });
    // Cambiar de tenant emite una sesion nueva y revoca la anterior.
    expect(nextCookie).not.toBe(cookie);
    await expect(
      redis.get(`auth:session:${previousSessionId}`),
    ).resolves.toBeNull();

    const foreign = await prisma.tenant.create({
      data: { name: `Foreign ${testId}`, slug: `auth-foreign-${testId}` },
    });
    await request(app.getHttpServer())
      .post('/api/auth/tenant')
      .set('Cookie', nextCookie)
      .send({ tenantId: foreign.id })
      .expect(403);
    await prisma.tenant.delete({ where: { id: foreign.id } });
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

function readIdentity(body: unknown): TestIdentity {
  const identity = body as Partial<TestIdentity>;
  if (!identity?.principal || !Array.isArray(identity.memberships)) {
    throw new Error('Expected an authentication identity response');
  }
  return identity as TestIdentity;
}
