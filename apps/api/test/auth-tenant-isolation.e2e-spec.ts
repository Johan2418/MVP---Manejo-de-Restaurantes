import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { login, registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}

describe('tenant session isolation (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const password = 'S3gura!para-aislamiento';
  const staffEmail = `tenant-staff-${testId}@example.com`;
  const adminEmail = `tenant-admin-${testId}@example.com`;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let staffCookie: string;
  let adminCookie: string;
  let staffTenantId: string;
  let staffUserId: string;
  let adminTenantId: string;
  let staffRestaurantId: string;
  let adminRestaurantId: string;
  let adminGuestId: string;
  let adminReservationId: string;
  let adminConversationId: string;

  beforeAll(async () => {
    if (!process.env.REDIS_URL) {
      throw new Error('REDIS_URL is required for tenant isolation e2e');
    }
    if (!process.env.SESSION_SECRET) {
      throw new Error('SESSION_SECRET is required for tenant isolation e2e');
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
    const staffPrincipal = await registerAndLogin(app, {
      email: staffEmail,
      password,
      tenantName: `Staff Tenant ${testId}`,
    });
    const adminPrincipal = await registerAndLogin(app, {
      email: adminEmail,
      password,
      tenantName: `Admin Tenant ${testId}`,
    });
    staffTenantId = staffPrincipal.tenantId;
    staffUserId = staffPrincipal.userId;
    adminTenantId = adminPrincipal.tenantId;
    await prisma.tenantMembership.update({
      where: {
        tenantId_userId: {
          tenantId: staffTenantId,
          userId: staffPrincipal.userId,
        },
      },
      data: { role: 'STAFF' },
    });

    const staffRestaurant = await prisma.restaurant.create({
      data: { tenantId: staffTenantId, name: `Staff Restaurant ${testId}` },
    });
    const adminRestaurant = await prisma.restaurant.create({
      data: { tenantId: adminTenantId, name: `Admin Restaurant ${testId}` },
    });
    staffRestaurantId = staffRestaurant.id;
    adminRestaurantId = adminRestaurant.id;

    const adminGuest = await prisma.guest.create({
      data: {
        tenantId: adminTenantId,
        name: 'Cross Tenant Guest',
        phone: `+5939${testId.replace(/\D/g, '').slice(-8).padStart(8, '0')}`,
      },
    });
    adminGuestId = adminGuest.id;
    const adminTable = await prisma.table.create({
      data: {
        restaurantId: adminRestaurantId,
        name: `Isolation ${testId}`,
        capacity: 4,
      },
    });
    const adminReservation = await prisma.reservation.create({
      data: {
        tenantId: adminTenantId,
        restaurantId: adminRestaurantId,
        guestId: adminGuestId,
        tableId: adminTable.id,
        startsAt: new Date('2026-08-17T18:00:00.000Z'),
        partySize: 2,
      },
    });
    adminReservationId = adminReservation.id;
    const adminConversation = await prisma.conversation.create({
      data: {
        tenantId: adminTenantId,
        restaurantId: adminRestaurantId,
        guestId: adminGuestId,
        channel: 'WHATSAPP',
        channelAddress: `whatsapp:+5938${testId.replace(/\D/g, '').slice(-8).padStart(8, '0')}`,
        peerAddress: adminGuest.phone,
      },
    });
    adminConversationId = adminConversation.id;

    staffCookie = (await login(app, { email: staffEmail, password })).cookie;
    adminCookie = adminPrincipal.cookie;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.tenant.deleteMany({
        where: {
          OR: [
            { id: { in: [staffTenantId, adminTenantId].filter(Boolean) } },
            { slug: `unauthorized-provisioning-${testId}` },
          ],
        },
      });
      await prisma.user.deleteMany({
        where: { email: { in: [staffEmail, adminEmail] } },
      });
    }
    if (app) await app.close();
  });

  it('returns 401 when an internal request has no session cookie', async () => {
    await request(app.getHttpServer())
      .get(
        `/api/tenants/${adminTenantId}/restaurants/${adminRestaurantId}/reservations/${adminReservationId}`,
      )
      .expect(401);
  });

  it.each([
    [
      'reservation',
      () =>
        `/api/tenants/${adminTenantId}/restaurants/${adminRestaurantId}/reservations/${adminReservationId}`,
    ],
    [
      'guest',
      () =>
        `/api/tenants/${adminTenantId}/restaurants/${adminRestaurantId}/guests/${adminGuestId}`,
    ],
    [
      'conversation',
      () =>
        `/api/tenants/${adminTenantId}/restaurants/${adminRestaurantId}/conversations/${adminConversationId}/messages`,
    ],
  ])('denies tenant-A STAFF access to a tenant-B %s', async (_name, route) => {
    await request(app.getHttpServer())
      .get(route())
      .set('Cookie', staffCookie)
      .expect(403);
  });

  it('allows STAFF to read its agenda and conversations', async () => {
    await request(app.getHttpServer())
      .get(
        `/api/tenants/${staffTenantId}/restaurants/${staffRestaurantId}/reservations?date=2026-08-17`,
      )
      .set('Cookie', staffCookie)
      .expect(200);

    await request(app.getHttpServer())
      .get(
        `/api/tenants/${staffTenantId}/restaurants/${staffRestaurantId}/conversations`,
      )
      .set('Cookie', staffCookie)
      .expect(200);
  });

  it('does not expose top-level tenant provisioning to a tenant ADMIN', async () => {
    const unauthorizedSlug = `unauthorized-provisioning-${testId}`;

    await request(app.getHttpServer())
      .post('/api/tenants')
      .set('Cookie', adminCookie)
      .send({
        name: `Unauthorized Provisioning ${testId}`,
        slug: unauthorizedSlug,
      })
      .expect(404);

    await expect(
      prisma.tenant.findUnique({ where: { slug: unauthorizedSlug } }),
    ).resolves.toBeNull();
  });

  it('lists only the authenticated principal tenant', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/tenants')
      .set('Cookie', adminCookie)
      .expect(200);
    const responseBody: unknown = response.body;

    expect(responseBody).toEqual([
      expect.objectContaining({ id: adminTenantId }),
    ]);
  });

  it('denies STAFF an ADMIN-only settings mutation', async () => {
    await request(app.getHttpServer())
      .patch(`/api/tenants/${staffTenantId}/restaurants/${staffRestaurantId}`)
      .set('Cookie', staffCookie)
      .send({ name: 'Unauthorized Rename' })
      .expect(403);

    await expect(
      prisma.auditEvent.findFirst({
        where: {
          tenantId: staffTenantId,
          actorUserId: staffUserId,
          action: 'AUTH_ROLE_DENIED',
        },
        orderBy: { occurredAt: 'desc' },
      }),
    ).resolves.toMatchObject({
      targetType: 'Route',
    });
  });

  it('allows ADMIN to perform a protected settings mutation', async () => {
    const updatedName = `Authorized Rename ${testId}`;
    await request(app.getHttpServer())
      .patch(`/api/tenants/${adminTenantId}/restaurants/${adminRestaurantId}`)
      .set('Cookie', adminCookie)
      .send({ name: updatedName })
      .expect(200);

    await expect(
      prisma.restaurant.findUnique({ where: { id: adminRestaurantId } }),
    ).resolves.toMatchObject({ name: updatedName });
  });
});
