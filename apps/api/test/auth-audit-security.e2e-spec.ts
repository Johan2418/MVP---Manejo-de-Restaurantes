import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { IntegrationProvider, IntegrationStatus, Prisma } from '@prisma/client';
import Redis from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ProviderCredentialVaultService } from '../src/integrations/provider-credential-vault.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}

describe('authentication and mutation audit security (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const password = 'S3gura!para-auditoria';
  const email = `audit-admin-${testId}@example.com`;
  const rawProviderSecret = `provider-secret-${testId}`;
  const rawOAuthToken = `oauth-token-${testId}`;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let credentialVault: ProviderCredentialVaultService;
  let redis: Redis;
  let tenantId: string;
  let userId: string;
  let restaurantId: string;
  let tableId: string;
  let cookie: string;
  const sessionKeys: string[] = [];

  beforeAll(async () => {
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
    credentialVault = app.get(ProviderCredentialVaultService);
    redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
    const principal = await registerAndLogin(app, {
      email,
      password,
      tenantName: `Audit Tenant ${testId}`,
    });
    tenantId = principal.tenantId;
    userId = principal.userId;
    cookie = principal.cookie;
    const restaurant = await prisma.restaurant.create({
      data: {
        tenantId,
        name: `Audit Restaurant ${testId}`,
        minimumLeadMinutes: 0,
        openingHours: {
          create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
            dayOfWeek,
            openTime: '00:00',
            closeTime: '23:59',
          })),
        },
      },
    });
    restaurantId = restaurant.id;
    const table = await prisma.table.create({
      data: { restaurantId, name: `Audit Table ${testId}`, capacity: 4 },
    });
    tableId = table.id;
    const sealedCredentials = credentialVault.seal(
      {
        tenantId,
        restaurantId,
        provider: IntegrationProvider.GOOGLE_CALENDAR,
      },
      {
        accessToken: rawOAuthToken,
        clientSecret: rawProviderSecret,
      },
    );
    await prisma.integration.create({
      data: {
        tenantId,
        restaurantId,
        provider: IntegrationProvider.GOOGLE_CALENDAR,
        status: IntegrationStatus.CONNECTED,
        credentials: Prisma.JsonNull,
        encryptedCredentials: sealedCredentials.encryptedCredentials,
        credentialsKeyVersion: sealedCredentials.credentialsKeyVersion,
        config: { calendarId: 'primary' },
      },
    });
  });

  afterAll(async () => {
    if (redis) {
      if (sessionKeys.length > 0) await redis.del(...sessionKeys);
      redis.disconnect();
    }
    if (prisma) {
      await prisma.outboxEvent.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.user.deleteMany({ where: { email } });
    }
    if (app) await app.close();
  });

  it('records login and logout without passwords or session identifiers', async () => {
    const auditCountBefore = await prisma.auditEvent.count({
      where: { tenantId, action: { in: ['AUTH_LOGIN', 'AUTH_LOGOUT'] } },
    });
    cookie = await login();
    await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .expect(201, { success: true });

    const events = await prisma.auditEvent.findMany({
      where: { tenantId, action: { in: ['AUTH_LOGIN', 'AUTH_LOGOUT'] } },
      orderBy: { occurredAt: 'desc' },
      take: 2,
    });
    expect(events.map(({ action }) => action).reverse()).toEqual([
      'AUTH_LOGIN',
      'AUTH_LOGOUT',
    ]);
    await expect(
      prisma.auditEvent.count({
        where: { tenantId, action: { in: ['AUTH_LOGIN', 'AUTH_LOGOUT'] } },
      }),
    ).resolves.toBe(auditCountBefore + 2);
    expect(events).toEqual([
      expect.objectContaining({ actorUserId: userId, targetId: userId }),
      expect.objectContaining({ actorUserId: userId, targetId: userId }),
    ]);
    expect(events.every(({ occurredAt }) => occurredAt instanceof Date)).toBe(
      true,
    );
    const serializedAuditRecords = JSON.stringify(events);
    const signedSessionValue = cookie.split('=', 2)[1];
    const rawSessionId = signedSessionValue.split('.', 1)[0];
    expect(serializedAuditRecords).not.toContain(password);
    expect(serializedAuditRecords).not.toContain(cookie);
    expect(serializedAuditRecords).not.toContain(signedSessionValue);
    expect(serializedAuditRecords).not.toContain(rawSessionId);

    cookie = await login();
  });

  it('records reservation create, update, and transition mutations', async () => {
    cookie = await login();
    const created = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations`)
      .set('Cookie', cookie)
      .send({
        guestName: 'Audit Guest',
        guestPhone: `+5939${testId.replace(/\D/g, '').slice(-8).padStart(8, '0')}`,
        tableId,
        startsAt: '2031-08-18T18:00:00.000Z',
        partySize: 2,
      })
      .expect(201);
    const reservationId = (created.body as { id: string }).id;

    await request(app.getHttpServer())
      .patch(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${reservationId}`,
      )
      .set('Cookie', cookie)
      .send({ partySize: 3 })
      .expect(200);
    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${reservationId}/transition`,
      )
      .set('Cookie', cookie)
      .send({ status: 'CONFIRMED' })
      .expect(201);

    const events = await prisma.auditEvent.findMany({
      where: { tenantId, targetId: reservationId },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map(({ action }) => action)).toEqual([
      'RESERVATION_CREATED',
      'RESERVATION_UPDATED',
      'RESERVATION_TRANSITIONED',
    ]);
    expect(events[1]).toMatchObject({
      metadata: { changedFields: ['partySize'] },
    });
    expect(events).toEqual([
      expect.objectContaining({
        actorUserId: userId,
        targetType: 'Reservation',
      }),
      expect.objectContaining({
        actorUserId: userId,
        targetType: 'Reservation',
      }),
      expect.objectContaining({
        actorUserId: userId,
        targetType: 'Reservation',
      }),
    ]);
    expect(events.every(({ occurredAt }) => occurredAt instanceof Date)).toBe(
      true,
    );
  });

  it('keeps a completed reservation mutation successful when audit persistence fails', async () => {
    cookie = await login();
    const auditCreate = jest
      .spyOn(prisma.auditEvent, 'create')
      .mockRejectedValueOnce(new Error('simulated audit outage'));

    try {
      const response = await request(app.getHttpServer())
        .post(
          `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations`,
        )
        .set('Cookie', cookie)
        .send({
          guestName: 'Audit Outage Guest',
          guestPhone: `+5938${testId.replace(/\D/g, '').slice(-8).padStart(8, '0')}`,
          tableId,
          startsAt: '2031-08-19T18:00:00.000Z',
          partySize: 2,
        })
        .expect(201);

      await expect(
        prisma.reservation.findUnique({
          where: { id: (response.body as { id: string }).id },
        }),
      ).resolves.toMatchObject({ tenantId, restaurantId });
    } finally {
      auditCreate.mockRestore();
    }
  });

  it('audits credential access without exposing provider credentials', async () => {
    cookie = await login();
    const response = await request(app.getHttpServer())
      .get(`/api/tenants/${tenantId}/restaurants/${restaurantId}/integrations`)
      .set('Cookie', cookie)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(rawOAuthToken);
    expect(JSON.stringify(response.body)).not.toContain(rawProviderSecret);
    const event = await prisma.auditEvent.findFirstOrThrow({
      where: { tenantId, action: 'INTEGRATION_CREDENTIAL_ACCESS' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(event).toMatchObject({
      actorUserId: userId,
      targetType: 'Restaurant',
      targetId: restaurantId,
    });
    expect(event.occurredAt).toBeInstanceOf(Date);
    expect(JSON.stringify(event.metadata)).not.toContain(rawOAuthToken);
    expect(JSON.stringify(event.metadata)).not.toContain(rawProviderSecret);
  });

  it('persists provider secrets only as decryptable ciphertext', async () => {
    const integration = await prisma.integration.findFirstOrThrow({
      where: {
        tenantId,
        restaurantId,
        provider: IntegrationProvider.GOOGLE_CALENDAR,
      },
    });

    expect(integration.credentials).toBeNull();
    expect(integration.encryptedCredentials).not.toBeNull();
    expect(
      Buffer.from(integration.encryptedCredentials ?? []).toString('utf8'),
    ).not.toContain(rawOAuthToken);
    expect(
      credentialVault.open(
        {
          tenantId,
          restaurantId,
          provider: IntegrationProvider.GOOGLE_CALENDAR,
        },
        {
          encryptedCredentials:
            integration.encryptedCredentials ?? new Uint8Array(),
          credentialsKeyVersion: integration.credentialsKeyVersion ?? -1,
        },
      ),
    ).toMatchObject({
      accessToken: rawOAuthToken,
      clientSecret: rawProviderSecret,
    });
  });

  it('rejects a disabled Google OAuth callback before token persistence', async () => {
    const integrationsBefore = await prisma.integration.count({
      where: { tenantId, restaurantId },
    });
    const state = Buffer.from(
      JSON.stringify({ tenantId, restaurantId }),
    ).toString('base64url');

    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .query({ code: 'provider-code', state })
      .expect(503);

    await expect(
      prisma.integration.count({ where: { tenantId, restaurantId } }),
    ).resolves.toBe(integrationsBefore);
  });

  async function login(): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    const setCookie = firstSetCookie(response.headers['set-cookie']);
    const nextCookie = setCookie.split(';', 1)[0];
    const signedSessionId = nextCookie.split('=', 2)[1];
    sessionKeys.push(`auth:session:${signedSessionId.split('.', 1)[0]}`);
    return nextCookie;
  }
});

function firstSetCookie(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  throw new Error('Expected login session cookie');
}
