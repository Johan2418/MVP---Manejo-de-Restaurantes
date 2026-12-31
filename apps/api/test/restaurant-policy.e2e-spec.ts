import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Channel } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import twilio from 'twilio';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReservationApplicationService } from '../src/reservations/reservation-application.service';
import { login, registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}
const API_PUBLIC_URL = 'https://api.reservas.example.test';
const TWILIO_AUTH_TOKEN = 'twilio-test-auth-token';
// No account SID, so replies are recorded without calling the Twilio API.
Object.assign(process.env, {
  API_PUBLIC_URL,
  TWILIO_ENABLED: 'true',
  TWILIO_AUTH_TOKEN,
});

type PolicyHttpBody = {
  timezone: string;
  defaultDurationMinutes: number;
  minimumLeadMinutes: number;
  maxPartySize: number;
  reminderHoursBefore: number;
  openingHours: Array<{
    id?: string;
    dayOfWeek: number;
    openTime: string;
    closeTime: string;
    enabled: boolean;
  }>;
  canEdit: boolean;
};

type AvailabilityHttpBody = {
  date: string;
  partySize: number;
  durationMinutes: number;
  slots: Array<{ startsAt: string }>;
};

describe('restaurant reservation policy (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const password = 'S3gura!para-politicas';
  const adminEmail = `policy-admin-${testId}@example.com`;
  const staffEmail = `policy-staff-${testId}@example.com`;
  const twilioPhoneNumber = `+5932${testId.replace(/\D/g, '').slice(-7).padStart(7, '0')}`;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let reservations: ReservationApplicationService;
  let adminCookie: string;
  let adminUserId: string;
  let adminTenantId: string;
  let adminRestaurantId: string;
  let staffCookie: string;
  let staffUserId: string;
  let staffTenantId: string;
  let staffRestaurantId: string;

  const policyUrl = (tenantId: string, restaurantId: string) =>
    `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservation-policy`;
  const availabilityUrl = (tenantId: string, restaurantId: string) =>
    `/api/tenants/${tenantId}/restaurants/${restaurantId}/availability`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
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
    reservations = app.get(ReservationApplicationService);

    const admin = await registerAndLogin(app, {
      email: adminEmail,
      password,
      tenantName: `Policy Admin Tenant ${testId}`,
    });
    adminCookie = admin.cookie;
    adminUserId = admin.userId;
    adminTenantId = admin.tenantId;

    const staff = await registerAndLogin(app, {
      email: staffEmail,
      password,
      tenantName: `Policy Staff Tenant ${testId}`,
    });
    staffUserId = staff.userId;
    staffTenantId = staff.tenantId;
    await prisma.tenantMembership.update({
      where: {
        tenantId_userId: { tenantId: staffTenantId, userId: staffUserId },
      },
      data: { role: 'STAFF' },
    });
    staffCookie = (await login(app, { email: staffEmail, password })).cookie;

    const adminRestaurant = await prisma.restaurant.create({
      data: {
        tenantId: adminTenantId,
        name: `Policy Admin Restaurant ${testId}`,
        timezone: 'America/Guayaquil',
        defaultDurationMinutes: 90,
        minimumLeadMinutes: 60,
        maxPartySize: 12,
        reminderHoursBefore: 2,
        twilioPhoneNumber,
        openingHours: {
          create: [
            {
              dayOfWeek: 5,
              openTime: '18:00',
              closeTime: '22:00',
              enabled: true,
            },
            {
              dayOfWeek: 1,
              openTime: '12:00',
              closeTime: '15:00',
              enabled: true,
            },
          ],
        },
        tables: { create: { name: 'Policy patio', capacity: 4 } },
      },
    });
    adminRestaurantId = adminRestaurant.id;

    const staffRestaurant = await prisma.restaurant.create({
      data: {
        tenantId: staffTenantId,
        name: `Policy Staff Restaurant ${testId}`,
        openingHours: {
          create: {
            dayOfWeek: 2,
            openTime: '11:30',
            closeTime: '20:00',
            enabled: true,
          },
        },
      },
    });
    staffRestaurantId = staffRestaurant.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.tenant.deleteMany({
        where: { id: { in: [adminTenantId, staffTenantId].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: { email: { in: [adminEmail, staffEmail] } },
      });
    }
    if (app) await app.close();
  });

  it('requires a session cookie', async () => {
    await request(app.getHttpServer())
      .get(policyUrl(adminTenantId, adminRestaurantId))
      .expect(401);
  });

  it('does not disclose a restaurant from another tenant', async () => {
    await request(app.getHttpServer())
      .get(policyUrl(adminTenantId, staffRestaurantId))
      .set('Cookie', adminCookie)
      .expect(404);

    await request(app.getHttpServer())
      .get(policyUrl(staffTenantId, staffRestaurantId))
      .set('Cookie', adminCookie)
      .expect(403);
  });

  it('allows STAFF to read the complete policy without edit permission', async () => {
    const response = await request(app.getHttpServer())
      .get(policyUrl(staffTenantId, staffRestaurantId))
      .set('Cookie', staffCookie)
      .expect(200);

    expect(response.body as PolicyHttpBody).toEqual({
      timezone: 'America/Guayaquil',
      defaultDurationMinutes: 90,
      minimumLeadMinutes: 60,
      maxPartySize: 12,
      reminderHoursBefore: 2,
      openingHours: [
        expect.objectContaining({
          dayOfWeek: 2,
          openTime: '11:30',
          closeTime: '20:00',
          enabled: true,
        }),
      ],
      canEdit: false,
    });
  });

  it('denies STAFF policy writes and records the role denial', async () => {
    await request(app.getHttpServer())
      .patch(policyUrl(staffTenantId, staffRestaurantId))
      .set('Cookie', staffCookie)
      .send({ maxPartySize: 20 })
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
    ).resolves.toMatchObject({ targetType: 'Route' });
  });

  it('atomically replaces scalar and opening-hour policy and audits the actor', async () => {
    const response = await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({
        timezone: 'America/Lima',
        defaultDurationMinutes: 75,
        minimumLeadMinutes: 120,
        maxPartySize: 18,
        reminderHoursBefore: 4,
        openingHours: [
          {
            dayOfWeek: 5,
            openTime: '18:00',
            closeTime: '23:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '18:00',
            closeTime: '22:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '15:00',
            enabled: true,
          },
        ],
      })
      .expect(200);

    const body = response.body as PolicyHttpBody;
    expect(body).toMatchObject({
      timezone: 'America/Lima',
      defaultDurationMinutes: 75,
      minimumLeadMinutes: 120,
      maxPartySize: 18,
      reminderHoursBefore: 4,
      canEdit: true,
    });
    expect(body.openingHours).toEqual([
      expect.objectContaining({ dayOfWeek: 1, openTime: '12:00' }),
      expect.objectContaining({ dayOfWeek: 1, openTime: '18:00' }),
      expect.objectContaining({ dayOfWeek: 5, openTime: '18:00' }),
    ]);

    await expect(
      prisma.restaurant.findUnique({
        where: { id: adminRestaurantId },
        include: {
          openingHours: {
            orderBy: [
              { dayOfWeek: 'asc' },
              { openTime: 'asc' },
              { closeTime: 'asc' },
            ],
          },
        },
      }),
    ).resolves.toMatchObject({
      timezone: 'America/Lima',
      defaultDurationMinutes: 75,
      minimumLeadMinutes: 120,
      maxPartySize: 18,
      reminderHoursBefore: 4,
      openingHours: [
        expect.objectContaining({ dayOfWeek: 1, openTime: '12:00' }),
        expect.objectContaining({ dayOfWeek: 1, openTime: '18:00' }),
        expect.objectContaining({ dayOfWeek: 5, openTime: '18:00' }),
      ],
    });

    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: {
        tenantId: adminTenantId,
        actorUserId: adminUserId,
        action: 'RESTAURANT_RESERVATION_POLICY_UPDATED',
        targetId: adminRestaurantId,
      },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit.targetType).toBe('Restaurant');
    expect(audit.metadata).toEqual({
      changedFields: [
        'defaultDurationMinutes',
        'maxPartySize',
        'minimumLeadMinutes',
        'openingHours',
        'reminderHoursBefore',
        'timezone',
      ],
      restaurantId: adminRestaurantId,
    });
  });

  it('merges a partial policy patch with the persisted complete policy', async () => {
    const response = await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({ minimumLeadMinutes: 30 })
      .expect(200);

    expect(response.body as PolicyHttpBody).toMatchObject({
      timezone: 'America/Lima',
      defaultDurationMinutes: 75,
      minimumLeadMinutes: 30,
      maxPartySize: 18,
      reminderHoursBefore: 4,
      canEdit: true,
    });
    expect((response.body as PolicyHttpBody).openingHours).toHaveLength(3);
  });

  it('rolls back an invalid overlapping schedule without an update audit', async () => {
    const before = await prisma.restaurant.findUniqueOrThrow({
      where: { id: adminRestaurantId },
      include: {
        openingHours: { orderBy: [{ dayOfWeek: 'asc' }, { openTime: 'asc' }] },
      },
    });
    const auditCount = await prisma.auditEvent.count({
      where: {
        tenantId: adminTenantId,
        action: 'RESTAURANT_RESERVATION_POLICY_UPDATED',
        targetId: adminRestaurantId,
      },
    });

    await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({
        timezone: 'Pacific/Invalid_Place',
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '18:00',
            enabled: true,
          },
          {
            dayOfWeek: 1,
            openTime: '17:30',
            closeTime: '20:00',
            enabled: true,
          },
        ],
      })
      .expect(400);

    const after = await prisma.restaurant.findUniqueOrThrow({
      where: { id: adminRestaurantId },
      include: {
        openingHours: { orderBy: [{ dayOfWeek: 'asc' }, { openTime: 'asc' }] },
      },
    });
    expect(after).toEqual(before);
    await expect(
      prisma.auditEvent.count({
        where: {
          tenantId: adminTenantId,
          action: 'RESTAURANT_RESERVATION_POLICY_UPDATED',
          targetId: adminRestaurantId,
        },
      }),
    ).resolves.toBe(auditCount);
  });

  it('returns opening hours ordered by weekday and time', async () => {
    const response = await request(app.getHttpServer())
      .get(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .expect(200);

    expect((response.body as PolicyHttpBody).openingHours).toEqual([
      expect.objectContaining({ dayOfWeek: 1, openTime: '12:00' }),
      expect.objectContaining({ dayOfWeek: 1, openTime: '18:00' }),
      expect.objectContaining({ dayOfWeek: 5, openTime: '18:00' }),
    ]);
  });

  it('applies the latest policy to internal availability and every booking channel', async () => {
    await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({
        timezone: 'America/Guayaquil',
        defaultDurationMinutes: 60,
        minimumLeadMinutes: 0,
        maxPartySize: 4,
        reminderHoursBefore: 2,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '12:00',
            closeTime: '14:00',
            enabled: true,
          },
        ],
      })
      .expect(200);

    await request(app.getHttpServer())
      .get(availabilityUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .query({ date: '2031-08-18', partySize: 2 })
      .expect(200)
      .expect(({ body }) => {
        const availability = body as AvailabilityHttpBody;
        expect(availability).toMatchObject({
          date: '2031-08-18',
          partySize: 2,
          durationMinutes: 60,
        });
        expect(availability.slots.map((slot) => slot.startsAt)).toEqual([
          '2031-08-18T17:00:00.000Z',
          '2031-08-18T17:30:00.000Z',
          '2031-08-18T18:00:00.000Z',
        ]);
      });

    await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({
        defaultDurationMinutes: 60,
        minimumLeadMinutes: 0,
        maxPartySize: 1,
        openingHours: [
          {
            dayOfWeek: 1,
            openTime: '13:00',
            closeTime: '15:00',
            enabled: true,
          },
        ],
      })
      .expect(200);

    await request(app.getHttpServer())
      .get(availabilityUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .query({ date: '2031-08-18', partySize: 2 })
      .expect(400);

    await request(app.getHttpServer())
      .get(availabilityUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .query({ date: '2031-08-18', partySize: 1 })
      .expect(200)
      .expect(({ body }) => {
        const availability = body as AvailabilityHttpBody;
        expect(availability.slots.map((slot) => slot.startsAt)).toEqual([
          '2031-08-18T18:00:00.000Z',
          '2031-08-18T18:30:00.000Z',
          '2031-08-18T19:00:00.000Z',
        ]);
      });

    for (const [, query] of [
      ['date', { date: '18-08-2031', partySize: 1 }],
      ['party size', { date: '2031-08-18', partySize: 0 }],
      ['duration', { date: '2031-08-18', partySize: 1, duration: 0 }],
      ['duration', { date: '2031-08-18', partySize: 1, duration: 1 }],
      ['duration', { date: '2031-08-18', partySize: 1, duration: 721 }],
    ]) {
      await request(app.getHttpServer())
        .get(availabilityUrl(adminTenantId, adminRestaurantId))
        .set('Cookie', adminCookie)
        .query(query)
        .expect(400);
    }

    for (const channel of Object.values(Channel)) {
      await expect(
        reservations.create({
          tenantId: adminTenantId,
          restaurantId: adminRestaurantId,
          guest: {
            name: `Policy ${channel}`,
            phone: `+5939000${channel.length}`,
          },
          startsAtLocal: '2031-08-18T13:00',
          partySize: 2,
          channel,
        }),
      ).rejects.toMatchObject({ status: 400 });
    }

    const whatsappPhone = `+5938${testId.replace(/\D/g, '').slice(-7).padStart(7, '0')}`;
    for (const [index, body] of [
      'Reservar',
      '2',
      '18/08/2031',
      '13:00',
      'Policy WhatsApp Guest',
    ].entries()) {
      const path = '/api/channels/twilio/messages';
      const payload = {
        From: `whatsapp:${whatsappPhone}`,
        To: `whatsapp:${twilioPhoneNumber}`,
        Body: body,
        MessageSid: `policy-whatsapp-${testId}-${index}`,
      };
      await request(app.getHttpServer())
        .post(path)
        .set(
          'X-Twilio-Signature',
          twilio.getExpectedTwilioSignature(
            TWILIO_AUTH_TOKEN,
            `${API_PUBLIC_URL}${path}`,
            payload,
          ),
        )
        .send(payload)
        .expect(200);
    }

    await expect(
      prisma.reservation.findFirst({
        where: {
          restaurantId: adminRestaurantId,
          guest: { phone: whatsappPhone },
        },
      }),
    ).resolves.toBeNull();
    const botReply = await prisma.message.findFirst({
      where: {
        direction: 'OUTBOUND',
        conversation: {
          restaurantId: adminRestaurantId,
          channel: Channel.WHATSAPP,
          peerAddress: whatsappPhone,
        },
      },
      orderBy: { sentAt: 'desc' },
    });
    expect(botReply?.body).toContain('No pude crear');
  });

  it('rejects a policy party-size limit unavailable to HTTP and WhatsApp', async () => {
    await request(app.getHttpServer())
      .patch(policyUrl(adminTenantId, adminRestaurantId))
      .set('Cookie', adminCookie)
      .send({ maxPartySize: 51 })
      .expect(400);
  });
});
