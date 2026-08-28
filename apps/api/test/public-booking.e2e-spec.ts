import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureTrustedProxy } from '../src/main';
import { PrismaService } from '../src/prisma/prisma.service';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined) process.env[name] = value;
}

describe('public booking API (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const tenantSlug = `public-booking-${testId}`;
  const bookingSlug = `casa-publica-${testId}`;
  const startsAtLocal = '2031-08-18T13:00';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tenantId: string;
  let restaurantId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureTrustedProxy(app);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    prisma = app.get(PrismaService);
    const tenant = await prisma.tenant.create({
      data: {
        name: `Public Booking ${testId}`,
        slug: tenantSlug,
        restaurants: {
          create: {
            name: `Casa Publica ${testId}`,
            bookingSlug,
            timezone: 'America/Guayaquil',
            minimumLeadMinutes: 0,
            openingHours: {
              create: {
                dayOfWeek: new Date('2031-08-18T12:00:00Z').getUTCDay(),
                openTime: '12:00',
                closeTime: '22:00',
                enabled: true,
              },
            },
            tables: { create: { name: 'M1', capacity: 2 } },
          },
        },
      },
      include: { restaurants: true },
    });
    tenantId = tenant.id;
    restaurantId = tenant.restaurants[0].id;
  });

  afterAll(async () => {
    if (tenantId && prisma) {
      await prisma.tenant.delete({ where: { id: tenantId } });
    }
    if (app) await app.close();
  });

  beforeEach(async () => {
    await prisma.publicBookingIdempotency.deleteMany({
      where: { restaurantId },
    });
    await prisma.reservation.deleteMany({ where: { restaurantId } });
    await prisma.guest.deleteMany({ where: { tenantId } });
    await prisma.restaurant.update({
      where: { id: restaurantId },
      data: { bookingSlug },
    });
  });

  it('serves only the safe public profile and availability for an opted-in slug', async () => {
    const profile = await request(app.getHttpServer())
      .get(`/api/public/restaurants/${bookingSlug}`)
      .expect(200);
    const profileBody = profile.body as Record<string, unknown>;
    expect(profileBody).toMatchObject({
      slug: bookingSlug,
      timezone: 'America/Guayaquil',
    });
    expect(profileBody).not.toHaveProperty('id');
    expect(profileBody).not.toHaveProperty('tenantId');

    const availability = await request(app.getHttpServer())
      .get(`/api/public/restaurants/${bookingSlug}/availability`)
      .query({ date: '2031-08-18', partySize: 2 })
      .expect(200);
    const availabilityBody = availability.body as {
      slots: Array<Record<string, unknown>>;
    };
    expect(availabilityBody.slots.length).toBeGreaterThan(0);
    expect(typeof availabilityBody.slots[0].startsAt).toBe('string');
    expect(availabilityBody.slots[0]).not.toHaveProperty('tableId');
  });

  it('requires an idempotency key and does not create a reservation without one', async () => {
    await request(app.getHttpServer())
      .post(`/api/public/restaurants/${bookingSlug}/reservations`)
      .send(publicRequest('+593999999901'))
      .expect(400);
    await expect(
      prisma.reservation.count({ where: { restaurantId } }),
    ).resolves.toBe(0);
  });

  it('replays concurrent live keys, then replaces an expired key without growing records', async () => {
    const path = `/api/public/restaurants/${bookingSlug}/reservations`;
    const body = publicRequest('+593999999902');
    const idempotencyKey = `same-key-${testId}`;
    const [first, second] = await Promise.all([
      request(app.getHttpServer())
        .post(path)
        .set('Idempotency-Key', idempotencyKey)
        .send(body),
      request(app.getHttpServer())
        .post(path)
        .set('Idempotency-Key', idempotencyKey)
        .send(body),
    ]);

    expect([first.status, second.status]).toEqual([201, 201]);
    const firstBody = first.body as { reservationId: string };
    const secondBody = second.body as { reservationId: string };
    expect(firstBody.reservationId).toBe(secondBody.reservationId);
    await expect(
      prisma.reservation.count({
        where: { restaurantId, guest: { phone: body.phone } },
      }),
    ).resolves.toBe(1);

    await prisma.publicBookingIdempotency.updateMany({
      where: { restaurantId, idempotencyKey },
      data: { expiresAt: new Date('2000-01-01T00:00:00.000Z') },
    });
    await request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', idempotencyKey)
      .send(body)
      .expect(409);
    await expect(
      prisma.publicBookingIdempotency.count({
        where: { restaurantId, idempotencyKey },
      }),
    ).resolves.toBe(1);
    const retained = await prisma.publicBookingIdempotency.findFirstOrThrow({
      where: { restaurantId, idempotencyKey },
    });
    expect(retained.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('returns safe alternatives when another key races for the occupied table', async () => {
    const path = `/api/public/restaurants/${bookingSlug}/reservations`;
    await request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', `occupy-key-${testId}`)
      .send(publicRequest('+593999999904'))
      .expect(201);
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Idempotency-Key', `other-key-${testId}`)
      .send(publicRequest('+593999999903'))
      .expect(409);

    const responseBody = response.body as {
      error: string;
      alternatives: unknown[];
    };
    expect(responseBody).toMatchObject({ error: 'NO_AVAILABILITY' });
    expect(responseBody.alternatives).toEqual(expect.any(Array));
    for (const alternative of responseBody.alternatives) {
      expect(alternative).not.toHaveProperty('tableId');
    }
  });

  it('returns 404 for a slug that was not explicitly enabled', async () => {
    await request(app.getHttpServer())
      .get('/api/public/restaurants/not-enabled')
      .expect(404);
  });

  it('rate limits repeated public reservation attempts', async () => {
    const rateSlug = `rate-${testId}`;
    try {
      await prisma.restaurant.update({
        where: { id: restaurantId },
        data: { bookingSlug: rateSlug },
      });
      const path = `/api/public/restaurants/${rateSlug}/reservations`;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await request(app.getHttpServer())
          .post(path)
          .set('X-Forwarded-For', '198.51.100.10')
          .set('Idempotency-Key', `rate-key-${testId}-${attempt}`)
          .send(publicRequest(`+593998${String(attempt).padStart(6, '0')}`));
        expect([201, 409]).toContain(response.status);
      }
      await request(app.getHttpServer())
        .post(path)
        .set('X-Forwarded-For', '198.51.100.10')
        .set('Idempotency-Key', `rate-key-${testId}-blocked`)
        .send(publicRequest('+593998999999'))
        .expect(429);
      const independentClient = await request(app.getHttpServer())
        .post(path)
        .set('X-Forwarded-For', '198.51.100.11')
        .set('Idempotency-Key', `rate-key-${testId}-independent`)
        .send(publicRequest('+593997999999'));
      expect(independentClient.status).toBe(409);
    } finally {
      await prisma.restaurant.update({
        where: { id: restaurantId },
        data: { bookingSlug },
      });
    }
  });

  function publicRequest(phone: string) {
    return {
      name: 'Ana Publica',
      phone,
      email: 'ana@example.com',
      startsAtLocal,
      partySize: 2,
    };
  }
});
