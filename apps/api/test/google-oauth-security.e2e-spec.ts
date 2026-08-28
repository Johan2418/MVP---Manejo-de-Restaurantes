import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { GoogleCalendarAdapter } from '../src/integrations/calendar/google-calendar.adapter';
import { PrismaService } from '../src/prisma/prisma.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

const enabledEnv = createPilotTestEnv({
  GOOGLE_CALENDAR_ENABLED: 'true',
  GOOGLE_CLIENT_ID: 'test-google-client',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3111/api/integrations/google/callback',
  GOOGLE_OAUTH_STATE_SECRET: 'test-google-oauth-state-secret-at-least-32-bytes',
});
const previousEnv = new Map<string, string | undefined>();
for (const [name, value] of Object.entries(enabledEnv)) {
  previousEnv.set(name, process.env[name]);
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}

describe('Google OAuth state security (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let exchangeCode: jest.SpyInstance;
  let tenantId: string;
  let otherTenantId: string;
  let restaurantId: string;
  let adminCookie: string;
  let otherAdminCookie: string;

  beforeAll(async () => {
    const fixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = fixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    prisma = app.get(PrismaService);

    const admin = await registerAndLogin(app, {
      email: `oauth-admin-${testId}@example.com`,
      password: 'S3cure!oauth-state-password',
      tenantName: `OAuth Tenant ${testId}`,
    });
    tenantId = admin.tenantId;
    adminCookie = admin.cookie;
    const otherAdmin = await registerAndLogin(app, {
      email: `oauth-other-${testId}@example.com`,
      password: 'S3cure!oauth-state-password',
      tenantName: `Other OAuth Tenant ${testId}`,
    });
    otherAdminCookie = otherAdmin.cookie;
    otherTenantId = otherAdmin.tenantId;
    const restaurant = await prisma.restaurant.create({
      data: {
        tenantId,
        name: `OAuth Restaurant ${testId}`,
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
    exchangeCode = jest
      .spyOn(app.get(GoogleCalendarAdapter), 'exchangeCode')
      .mockResolvedValue({
        credentials: { accessToken: `oauth-access-${testId}` },
        config: { calendarId: 'primary' },
      });
  });

  afterAll(async () => {
    exchangeCode?.mockRestore();
    if (prisma && tenantId) {
      await prisma.tenant.deleteMany({
        where: { id: { in: [tenantId, otherTenantId] } },
      });
      await prisma.user.deleteMany({
        where: {
          email: {
            in: [
              `oauth-admin-${testId}@example.com`,
              `oauth-other-${testId}@example.com`,
            ],
          },
        },
      });
    }
    if (app) await app.close();
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('does not exchange or persist for tampered, expired, replayed, or wrong-user state', async () => {
    const initialIntegrations = await integrationCount();
    const tampered = await issueState();
    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .set('Cookie', adminCookie)
      .query({ code: 'tampered-code', state: alter(tampered) })
      .redirects(0)
      .expect(400);

    const expired = await issueState();
    await prisma.googleOAuthState.update({
      where: { stateHash: hash(expired) },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .set('Cookie', adminCookie)
      .query({ code: 'expired-code', state: expired })
      .redirects(0)
      .expect(400);

    const wrongUser = await issueState();
    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .set('Cookie', otherAdminCookie)
      .query({ code: 'wrong-user-code', state: wrongUser })
      .redirects(0)
      .expect(403);

    const valid = await issueState();
    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .set('Cookie', adminCookie)
      .query({ code: 'valid-code', state: valid })
      .redirects(0)
      .expect(302);
    await request(app.getHttpServer())
      .get('/api/integrations/google/callback')
      .set('Cookie', adminCookie)
      .query({ code: 'replay-code', state: valid })
      .redirects(0)
      .expect(400);

    await expect(integrationCount()).resolves.toBe(initialIntegrations + 1);
    expect(exchangeCode).toHaveBeenCalledTimes(1);
  });

  it('allows exactly one concurrent callback to consume the same state', async () => {
    const state = await issueState();
    const callback = () =>
      request(app.getHttpServer())
        .get('/api/integrations/google/callback')
        .set('Cookie', adminCookie)
        .query({ code: 'concurrent-code', state })
        .redirects(0);

    const [first, second] = await Promise.all([callback(), callback()]);
    expect([first.status, second.status].sort()).toEqual([302, 400]);
    expect(exchangeCode).toHaveBeenCalledTimes(2);
  });

  async function issueState(): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/integrations/google/connect`,
      )
      .set('Cookie', adminCookie)
      .expect(201);
    const state = new URL(
      (response.body as { url: string }).url,
    ).searchParams.get('state');
    expect(state).toBeTruthy();
    expect(state).not.toContain(tenantId);
    expect(state).not.toContain(restaurantId);
    return state!;
  }

  function integrationCount(): Promise<number> {
    return prisma.integration.count({ where: { tenantId, restaurantId } });
  }
});

function alter(value: string): string {
  return `${value.slice(0, -1)}${value.endsWith('a') ? 'b' : 'a'}`;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
