import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  IntegrationProvider,
  IntegrationStatus,
  ReservationStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { CalendarSyncService } from '../src/integrations/calendar/calendar-sync.service';
import { IntegrationsService } from '../src/integrations/integrations.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}
// Enabled so the request reaches the CalDAV check instead of the feature gate.
process.env.GOOGLE_CALENDAR_ENABLED = 'true';

describe('CalDAV containment (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  let app: INestApplication<App>;
  let cookie: string;
  let tenantId: string;
  let restaurantId: string;
  let prisma: PrismaService;
  let integrations: IntegrationsService;
  let queue: Queue;
  const syncRestaurant = jest.fn();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(CalendarSyncService)
      .useValue({ syncRestaurant })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    const session = await registerAndLogin(app, {
      email: `caldav-containment-${testId}@example.com`,
      password: 'S3gura!para-caldav-e2e',
      tenantName: `CalDAV containment ${testId}`,
    });
    cookie = session.cookie;
    tenantId = session.tenantId;
    prisma = app.get(PrismaService);
    integrations = app.get(IntegrationsService);
    queue = app.get<Queue>(getQueueToken('calendar-sync'));

    const restaurant = await prisma.restaurant.create({
      data: { tenantId, name: `CalDAV containment restaurant ${testId}` },
    });
    restaurantId = restaurant.id;
  });

  afterEach(async () => {
    syncRestaurant.mockClear();
    if (queue && restaurantId) await queue.remove(`sync-${restaurantId}`);
    if (prisma && restaurantId) {
      await prisma.integration.deleteMany({
        where: { restaurantId, provider: IntegrationProvider.CALDAV },
      });
    }
  });

  afterAll(async () => {
    if (prisma) await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app.close();
  });

  it('does not register legacy CalDAV connect or disconnect routes', async () => {
    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/integrations/caldav/connect`,
      )
      .set('Cookie', cookie)
      .send({
        url: 'http://127.0.0.1:1/calendar',
        username: 'legacy-user',
        password: 'legacy-secret',
      })
      .expect(404);

    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/integrations/caldav/disconnect`,
      )
      .set('Cookie', cookie)
      .expect(404);
  });

  it('blocks a historical CalDAV row before sync or adapter work', async () => {
    const integration = await prisma.integration.create({
      data: {
        tenantId,
        restaurantId,
        provider: IntegrationProvider.CALDAV,
        status: IntegrationStatus.CONNECTED,
        credentials: {
          calendarUrl: 'http://127.0.0.1:1/calendar',
          username: 'legacy-user',
          password: 'legacy-secret',
        },
      },
    });

    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/integrations/${integration.id}/sync`,
      )
      .set('Cookie', cookie)
      .expect(404);

    expect(syncRestaurant).not.toHaveBeenCalled();
  });

  it('does not enqueue sync work for a restaurant with only historical CalDAV', async () => {
    await prisma.integration.create({
      data: {
        tenantId,
        restaurantId,
        provider: IntegrationProvider.CALDAV,
        status: IntegrationStatus.CONNECTED,
        credentials: { calendarUrl: 'http://127.0.0.1:1/calendar' },
      },
    });
    const table = await prisma.table.create({
      data: {
        restaurantId,
        name: `CalDAV containment table ${testId}`,
        capacity: 4,
      },
    });
    const reservation = await prisma.reservation.create({
      data: {
        tenantId,
        restaurantId,
        tableId: table.id,
        startsAt: new Date(Date.now() + 60 * 60_000),
        partySize: 2,
        status: ReservationStatus.CONFIRMED,
      },
    });

    await integrations.onReservationChanged({
      payload: { reservationId: reservation.id },
    } as never);

    expect(await queue.getJob(`sync-${restaurantId}`)).toBeUndefined();
  });
});
