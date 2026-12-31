import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuditService } from '../src/audit/audit.service';
import { configureTrustedProxy } from '../src/main';
import { PrismaService } from '../src/prisma/prisma.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined) process.env[name] = value;
}

/**
 * La pagina publica de reservas se activa poniendo `bookingSlug` en el
 * restaurante. Antes solo se podia hacer editando la base a mano, asi que
 * estas pruebas fijan el contrato del interruptor: quien puede accionarlo, que
 * pasa si dos restaurantes eligen el mismo slug, y que despublicar de verdad
 * cierra la puerta.
 */
describe('booking slug publication (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const adminEmail = `publish-admin-${testId}@example.com`;
  const otherEmail = `publish-other-${testId}@example.com`;
  const password = 'S3gura!para-publicar';
  const slug = `casa-publicada-${testId}`;

  let app: INestApplication<App>;
  let prisma: PrismaService;
  let adminCookie: string;
  let tenantId: string;
  let restaurantId: string;
  let otherCookie: string;
  let otherTenantId: string;
  let otherRestaurantId: string;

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

    const admin = await registerAndLogin(app, {
      email: adminEmail,
      password,
      tenantName: `Publish Tenant ${testId}`,
    });
    adminCookie = admin.cookie;
    tenantId = admin.tenantId;
    restaurantId = await createRestaurant(
      adminCookie,
      tenantId,
      `Casa Publicada ${testId}`,
    );

    const other = await registerAndLogin(app, {
      email: otherEmail,
      password,
      tenantName: `Rival Tenant ${testId}`,
    });
    otherCookie = other.cookie;
    otherTenantId = other.tenantId;
    otherRestaurantId = await createRestaurant(
      otherCookie,
      otherTenantId,
      `Casa Rival ${testId}`,
    );
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { in: [adminEmail, otherEmail] } },
        select: { id: true },
      });
      const userIds = users.map(({ id }) => id);
      if (userIds.length > 0) {
        await prisma.tenant.deleteMany({
          where: { memberships: { some: { userId: { in: userIds } } } },
        });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    }
    if (app) await app.close();
  });

  async function createRestaurant(
    cookie: string,
    tenant: string,
    name: string,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/tenants/${tenant}/restaurants`)
      .set('Cookie', cookie)
      .send({ name, timezone: 'America/Guayaquil' })
      .expect(201);
    return (response.body as { id: string }).id;
  }

  function patchRestaurant(
    cookie: string,
    tenant: string,
    restaurant: string,
    body: Record<string, unknown>,
  ) {
    return request(app.getHttpServer())
      .patch(`/api/tenants/${tenant}/restaurants/${restaurant}`)
      .set('Cookie', cookie)
      .send(body);
  }

  it('is unreachable until an admin publishes a slug', async () => {
    await request(app.getHttpServer())
      .get(`/api/public/restaurants/${slug}`)
      .expect(404);

    const published = await patchRestaurant(
      adminCookie,
      tenantId,
      restaurantId,
      { bookingSlug: slug },
    ).expect(200);
    expect((published.body as { bookingSlug: string }).bookingSlug).toBe(slug);

    const profile = await request(app.getHttpServer())
      .get(`/api/public/restaurants/${slug}`)
      .expect(200);
    expect((profile.body as { slug: string }).slug).toBe(slug);

    await expect(
      prisma.auditEvent.count({
        where: {
          tenantId,
          targetType: 'Restaurant',
          targetId: restaurantId,
          action: 'RESTAURANT_BOOKING_PAGE_PUBLISHED',
        },
      }),
    ).resolves.toBe(1);
  });

  it('rejects a slug already taken by another tenant with 409', async () => {
    // Un tenant ajeno no puede siquiera intentarlo contra el tenant del dueno.
    await patchRestaurant(otherCookie, tenantId, otherRestaurantId, {
      bookingSlug: slug,
    }).expect(403);

    await patchRestaurant(otherCookie, otherTenantId, otherRestaurantId, {
      bookingSlug: slug,
    }).expect(409);

    // El slug sigue resolviendo al restaurante original, no al que lo intento.
    // El perfil publico no expone el id interno a proposito, asi que se
    // identifica por nombre.
    const profile = await request(app.getHttpServer())
      .get(`/api/public/restaurants/${slug}`)
      .expect(200);
    expect((profile.body as { name: string }).name).toBe(
      `Casa Publicada ${testId}`,
    );
  });

  it('audits a slug published on creation and rejects duplicates with 409', async () => {
    const createdSlug = `casa-nueva-${testId}`;
    const create = (name: string, bookingSlug: string) =>
      request(app.getHttpServer())
        .post(`/api/tenants/${tenantId}/restaurants`)
        .set('Cookie', adminCookie)
        .send({ name, bookingSlug });

    const created = await create('Casa Nueva', createdSlug).expect(201);
    const sameSlug = await create('Otra Casa', createdSlug).expect(409);
    expect((sameSlug.body as { message: string }).message).toContain('slug');
    const sameName = await create('Casa Nueva', `otra-${testId}`).expect(409);
    expect((sameName.body as { message: string }).message).toContain('name');

    await expect(
      prisma.auditEvent.count({
        where: {
          tenantId,
          targetId: (created.body as { id: string }).id,
          action: 'RESTAURANT_BOOKING_PAGE_PUBLISHED',
        },
      }),
    ).resolves.toBe(1);
  });

  it('does not publish when the audit record cannot be written', async () => {
    const unauditedSlug = `sin-auditoria-${testId}`;
    const record = jest
      .spyOn(app.get(AuditService), 'record')
      .mockRejectedValue(new Error('audit unavailable'));
    try {
      await request(app.getHttpServer())
        .post(`/api/tenants/${tenantId}/restaurants`)
        .set('Cookie', adminCookie)
        .send({ name: 'Sin Auditoria', bookingSlug: unauditedSlug })
        .expect(500);
      await patchRestaurant(adminCookie, tenantId, restaurantId, {
        bookingSlug: unauditedSlug,
      }).expect(500);

      // Sin el cliente de la transaccion, la traza se escribiria por separado.
      expect(record).toHaveBeenCalledTimes(2);
      for (const [, client] of record.mock.calls) {
        expect(client).toBeDefined();
      }
    } finally {
      record.mockRestore();
    }

    await expect(
      prisma.restaurant.count({ where: { bookingSlug: unauditedSlug } }),
    ).resolves.toBe(0);
  });

  it('tells the booking page when a key was already used with other data', async () => {
    const book = (name: string) =>
      request(app.getHttpServer())
        .post(`/api/public/restaurants/${slug}/reservations`)
        .set('Idempotency-Key', `reused-key-${testId}`)
        .send({
          name,
          phone: '+593999999999',
          startsAtLocal: '2031-08-18T18:00',
          partySize: 2,
        });

    await prisma.openingHour.create({
      data: {
        restaurantId,
        dayOfWeek: 1,
        openTime: '12:00',
        closeTime: '22:00',
      },
    });
    // Sin mesas no hay lugar, pero la clave queda ligada a estos datos.
    const first = await book('Ana').expect(409);
    expect((first.body as { error: string }).error).toBe('NO_AVAILABILITY');
    const second = await book('Ana Paz').expect(409);
    expect((second.body as { error: string }).error).toBe(
      'IDEMPOTENCY_KEY_REUSED',
    );
  });

  it('rejects malformed slugs without touching the published page', async () => {
    for (const invalid of ['AB', 'Con Mayusculas', '-guion-inicial', 'a']) {
      await patchRestaurant(adminCookie, tenantId, restaurantId, {
        bookingSlug: invalid,
      }).expect(400);
    }

    await request(app.getHttpServer())
      .get(`/api/public/restaurants/${slug}`)
      .expect(200);
  });

  it('closes the public page again when the slug is cleared', async () => {
    await patchRestaurant(adminCookie, tenantId, restaurantId, {
      bookingSlug: null,
    }).expect(200);

    await request(app.getHttpServer())
      .get(`/api/public/restaurants/${slug}`)
      .expect(404);

    await expect(
      prisma.auditEvent.count({
        where: {
          tenantId,
          targetId: restaurantId,
          action: 'RESTAURANT_BOOKING_PAGE_UNPUBLISHED',
        },
      }),
    ).resolves.toBe(1);
  });
});
