import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Channel, ReservationStatus } from '@prisma/client';
import { DOMAIN_EVENTS } from '@reservas/shared';
import type { Job, Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { ChannelsService } from '../src/channels/channels.service';
import { TwilioService } from '../src/channels/twilio.service';
import { localDateTimeToUtc, toLocalMinute } from '../src/common/dates';
import { DomainEventsService } from '../src/domain-events/domain-events.service';
import { ReminderOutboxReconcilerService } from '../src/reminders/reminder-outbox-reconciler.service';
import { REMINDER_RECONCILE_EVENT } from '../src/reminders/reminder-outbox.constants';
import { RemindersProcessor } from '../src/reminders/reminders.processor';
import { RemindersService } from '../src/reminders/reminders.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReservationApplicationService } from '../src/reservations/reservation-application.service';
import { registerAndLogin } from './support/auth-test-client';
import { createPilotTestEnv } from './support/test-environment';

for (const [name, value] of Object.entries(createPilotTestEnv())) {
  if (value !== undefined && !process.env[name]) process.env[name] = value;
}

type ReservationHttpBody = {
  id: string;
  status: ReservationStatus;
  startsAt: string;
  partySize: number;
  durationMinutes: number;
  tableId: string;
  customerNotes: string | null;
  internalNotes: string | null;
  completedAt: string | null;
  table?: { name: string; capacity: number } | null;
};

type AlternativesHttpBody = {
  kind: 'alternatives';
  slots: Array<{ startsAtLocal: string; capacity: number }>;
};

type ReminderJobData = {
  reservationId: string;
  occurrenceStartsAt: string;
  occurrenceDurationMinutes: number;
};

describe('reservation mutation path inventory (e2e)', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const password = 'S3gura!para-rutas-reserva';
  const email = `reservation-paths-${testId}@example.com`;
  const timezone = 'America/Guayaquil';
  const twilioPhoneNumber = `+5932${testId.replace(/\D/g, '').slice(-7).padStart(7, '0')}`;
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tenantId: string;
  let userId: string;
  let restaurantId: string;
  let smallTableId: string;
  let largeTableId: string;
  let cookie: string;
  let reminderQueue: Queue<ReminderJobData>;
  let reminders: RemindersService;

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
    reminderQueue = app.get<Queue<ReminderJobData>>(getQueueToken('reminders'));
    reminders = app.get(RemindersService);
    const principal = await registerAndLogin(app, {
      email,
      password,
      tenantName: `Reservation Paths Tenant ${testId}`,
    });
    tenantId = principal.tenantId;
    userId = principal.userId;
    cookie = principal.cookie;

    const restaurant = await prisma.restaurant.create({
      data: {
        tenantId,
        name: `Reservation Paths Restaurant ${testId}`,
        timezone,
        defaultDurationMinutes: 60,
        minimumLeadMinutes: 0,
        maxPartySize: 12,
        twilioPhoneNumber,
        openingHours: {
          create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
            dayOfWeek,
            openTime: '00:00',
            closeTime: '23:59',
          })),
        },
        tables: {
          create: [
            { name: 'Small', capacity: 2 },
            { name: 'Medium', capacity: 4 },
            { name: 'Large', capacity: 6 },
          ],
        },
      },
    });
    restaurantId = restaurant.id;
    const [smallTable, largeTable] = await Promise.all([
      prisma.table.findFirstOrThrow({
        where: { restaurantId, name: 'Small' },
      }),
      prisma.table.findFirstOrThrow({
        where: { restaurantId, name: 'Large' },
      }),
    ]);
    smallTableId = smallTable.id;
    largeTableId = largeTable.id;
  });

  afterAll(async () => {
    if (prisma && tenantId) {
      await prisma.outboxEvent.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.user.deleteMany({ where: { email } });
    }
    if (app) await app.close();
  });

  it('creates an initially confirmed reservation with one scheduled reminder lifecycle', async () => {
    const created = await createInternalReservation({
      guestName: 'Initially Confirmed Guest',
      guestPhone: uniquePhone('11'),
      startsAt: '2031-08-27T23:00:00.000Z',
      partySize: 2,
      status: ReservationStatus.CONFIRMED,
    });

    expect(created.status).toBe(ReservationStatus.CONFIRMED);
    expect(typeof created.tableId).toBe('string');
    const artifacts = await mutationArtifacts(created.id);
    expect(artifacts.audits).toEqual([
      expect.objectContaining({
        action: 'RESERVATION_CREATED',
        actorUserId: userId,
      }),
      expect.objectContaining({
        action: 'RESERVATION_CONFIRMED',
        actorUserId: userId,
      }),
    ]);
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CONFIRMED,
      REMINDER_RECONCILE_EVENT,
    ]);
    expect(
      artifacts.outbox
        .filter(({ eventType }) => eventType === REMINDER_RECONCILE_EVENT)
        .map(({ version }) => version)
        .sort((left, right) => left - right),
    ).toEqual([1, 2]);

    const reconciler = new ReminderOutboxReconcilerService(prisma, reminders);
    await reconciler.processAvailable(100);
    await expect(
      prisma.outboxEvent.findMany({
        where: {
          aggregateId: created.id,
          eventType: REMINDER_RECONCILE_EVENT,
        },
        orderBy: { version: 'asc' },
        select: { status: true },
      }),
    ).resolves.toEqual([{ status: 'PROCESSED' }, { status: 'PROCESSED' }]);
    await expect(reminderJobNames(created.id)).resolves.toEqual([
      'auto-no-show',
      'send-reminder',
    ]);

    await removeReminderJobs(created.id);
  });

  it('allocates internal creates, returns ordered alternatives, and removes auto-assignment', async () => {
    const first = await createInternalReservation({
      guestName: 'Internal Guest',
      guestPhone: uniquePhone('1'),
      startsAt: '2031-08-18T23:00:00.000Z',
      partySize: 3,
      tableId: '',
    });

    expect(first).toMatchObject({
      status: ReservationStatus.REQUESTED,
      partySize: 3,
      table: { name: 'Medium', capacity: 4 },
    });
    expect(first.tableId).toEqual(expect.any(String));

    const larger = await createInternalReservation({
      guestName: 'Large-table Guest',
      guestPhone: uniquePhone('2'),
      startsAt: '2031-08-18T23:00:00.000Z',
      partySize: 5,
    });
    expect(larger).toMatchObject({
      status: ReservationStatus.REQUESTED,
      table: { name: 'Large', capacity: 6 },
    });

    const unavailableResponse = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations`)
      .set('Cookie', cookie)
      .send({
        guestName: 'Alternative Guest',
        guestPhone: uniquePhone('6'),
        startsAt: '2031-08-18T23:00:00.000Z',
        partySize: 3,
      })
      .expect(201);
    const unavailable = unavailableResponse.body as AlternativesHttpBody;

    expect(unavailable.kind).toBe('alternatives');
    expect(unavailable.slots[0]).toEqual(
      expect.objectContaining({
        startsAtLocal: '2031-08-18T19:00',
        capacity: 4,
      }),
    );
    expect(unavailable.slots.map(({ startsAtLocal }) => startsAtLocal)).toEqual(
      ['2031-08-18T19:00', '2031-08-18T19:00', '2031-08-18T19:30'],
    );

    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/auto-assign`,
      )
      .set('Cookie', cookie)
      .expect(404);

    await expect(activeReservationsWithoutTables()).resolves.toBe(0);
    const firstArtifacts = await mutationArtifacts(first.id);
    expect(firstArtifacts.audits).toEqual([
      expect.objectContaining({
        action: 'RESERVATION_CREATED',
        actorUserId: userId,
      }),
    ]);
    expectOutboxTypes(firstArtifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
    ]);
  });

  it('routes internal reschedule, confirm, and cancel through compatible audit/outbox envelopes', async () => {
    const created = await createInternalReservation({
      guestName: 'Lifecycle Guest',
      guestPhone: uniquePhone('3'),
      startsAt: '2031-08-19T23:00:00.000Z',
      partySize: 2,
    });

    const rescheduleResponse = await request(app.getHttpServer())
      .patch(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${created.id}`,
      )
      .set('Cookie', cookie)
      .send({ startsAt: '2031-08-20T00:00:00.000Z', partySize: 4 })
      .expect(200);
    const rescheduled = rescheduleResponse.body as ReservationHttpBody;
    expect(rescheduled).toMatchObject({
      id: created.id,
      status: ReservationStatus.REQUESTED,
      partySize: 4,
      startsAt: '2031-08-20T00:00:00.000Z',
    });
    expect(rescheduled.tableId).toEqual(expect.any(String));

    const confirmed = await transition(created.id, ReservationStatus.CONFIRMED);
    expect(confirmed).toMatchObject({
      id: created.id,
      status: ReservationStatus.CONFIRMED,
      tableId: rescheduled.tableId,
    });

    await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${created.id}/transition`,
      )
      .set('Cookie', cookie)
      .send({ status: ReservationStatus.CONFIRMED })
      .expect(400);

    const cancelled = await transition(created.id, ReservationStatus.CANCELLED);
    expect(cancelled).toMatchObject({
      id: created.id,
      status: ReservationStatus.CANCELLED,
      tableId: rescheduled.tableId,
    });

    const artifacts = await mutationArtifacts(created.id);
    expect(artifacts.audits).toEqual([
      expect.objectContaining({
        action: 'RESERVATION_CREATED',
        actorUserId: userId,
      }),
      expect.objectContaining({
        action: 'RESERVATION_UPDATED',
        actorUserId: userId,
      }),
      expect.objectContaining({
        action: 'RESERVATION_TRANSITIONED',
        actorUserId: userId,
      }),
      expect.objectContaining({
        action: 'RESERVATION_TRANSITIONED',
        actorUserId: userId,
      }),
    ]);
    expect(artifacts.audits[1].metadata).toEqual({
      changedFields: ['partySize', 'startsAt'],
      restaurantId,
    });
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_RESCHEDULED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CONFIRMED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CANCELLED,
      REMINDER_RECONCILE_EVENT,
    ]);
    expect(
      artifacts.outbox
        .filter(({ eventType }) => eventType === REMINDER_RECONCILE_EVENT)
        .map(({ version }) => version)
        .sort((left, right) => left - right),
    ).toEqual([1, 2, 3, 4]);
    expect(artifacts.outbox.every(hasCompatibleEnvelope)).toBe(true);
    await expect(activeReservationsWithoutTables()).resolves.toBe(0);
  });

  it('preserves every authenticated PATCH field through one durable mutation', async () => {
    const created = await createInternalReservation({
      guestName: 'Patch Guest',
      guestPhone: uniquePhone('7'),
      startsAt: '2031-08-22T23:00:00.000Z',
      partySize: 2,
    });

    const response = await request(app.getHttpServer())
      .patch(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${created.id}`,
      )
      .set('Cookie', cookie)
      .send({
        startsAt: '2031-08-23T00:00:00.000Z',
        durationMinutes: 120,
        partySize: 5,
        tableId: largeTableId,
        customerNotes: 'Mesa tranquila',
        internalNotes: 'Celebración',
      })
      .expect(200);
    const updated = response.body as ReservationHttpBody;

    expect(updated).toMatchObject({
      id: created.id,
      startsAt: '2031-08-23T00:00:00.000Z',
      durationMinutes: 120,
      partySize: 5,
      tableId: largeTableId,
      customerNotes: 'Mesa tranquila',
      internalNotes: 'Celebración',
    });
    const artifacts = await mutationArtifacts(created.id);
    expect(artifacts.audits[1]).toMatchObject({
      action: 'RESERVATION_UPDATED',
      actorUserId: userId,
    });
    expect(artifacts.audits[1].metadata).toEqual({
      changedFields: [
        'customerNotes',
        'durationMinutes',
        'internalNotes',
        'partySize',
        'startsAt',
        'tableId',
      ],
      restaurantId,
    });
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_RESCHEDULED,
      REMINDER_RECONCILE_EVENT,
    ]);
  });

  it('returns alternatives without mutating when a manual table conflicts', async () => {
    const startsAt = '2031-08-24T23:00:00.000Z';
    const first = await createInternalReservation({
      guestName: 'Manual Table First',
      guestPhone: uniquePhone('8'),
      startsAt,
      partySize: 2,
    });
    expect(first.tableId).toBe(smallTableId);
    const second = await createInternalReservation({
      guestName: 'Manual Table Second',
      guestPhone: uniquePhone('9'),
      startsAt,
      partySize: 2,
    });
    const before = await mutationArtifacts(second.id);

    const response = await request(app.getHttpServer())
      .patch(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${second.id}`,
      )
      .set('Cookie', cookie)
      .send({ tableId: smallTableId })
      .expect(200);
    const result = response.body as AlternativesHttpBody;

    expect(result.kind).toBe('alternatives');
    expect(result.slots[0]).toEqual(
      expect.objectContaining({ startsAtLocal: '2031-08-24T18:00' }),
    );
    await expect(
      prisma.reservation.findUniqueOrThrow({ where: { id: second.id } }),
    ).resolves.toMatchObject({ tableId: second.tableId });
    const after = await mutationArtifacts(second.id);
    expect(after.audits).toHaveLength(before.audits.length);
    expect(after.outbox).toHaveLength(before.outbox.length);
  });

  it('completes a confirmed reservation through the application service', async () => {
    const created = await createInternalReservation({
      guestName: 'Completed Guest',
      guestPhone: uniquePhone('0'),
      startsAt: '2031-08-25T23:00:00.000Z',
      partySize: 2,
    });
    await transition(created.id, ReservationStatus.CONFIRMED);

    const completed = await transition(created.id, ReservationStatus.COMPLETED);

    expect(completed).toMatchObject({
      status: ReservationStatus.COMPLETED,
    });
    expect(typeof completed.completedAt).toBe('string');
    const guest = await prisma.guest.findFirstOrThrow({
      where: { reservations: { some: { id: created.id } } },
    });
    expect(guest.visits).toBe(1);
    const artifacts = await mutationArtifacts(created.id);
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CONFIRMED,
      REMINDER_RECONCILE_EVENT,
      'reservation.completed',
      REMINDER_RECONCILE_EVENT,
    ]);
  });

  it('marks a confirmed reservation no-show through the reminder worker', async () => {
    const created = await createInternalReservation({
      guestName: 'No Show Guest',
      guestPhone: uniquePhone('10'),
      startsAt: '2031-08-26T23:00:00.000Z',
      partySize: 2,
    });
    await transition(created.id, ReservationStatus.CONFIRMED);
    const processor = reminderProcessor();

    await processor.process({
      name: 'auto-no-show',
      data: {
        reservationId: created.id,
        occurrenceStartsAt: '2031-08-26T23:00:00.000Z',
        occurrenceDurationMinutes: 60,
      },
    } as Job<ReminderJobData>);

    const reservation = await prisma.reservation.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(reservation.status).toBe(ReservationStatus.NO_SHOW);
    expect(reservation.completedAt).toBeInstanceOf(Date);
    const artifacts = await mutationArtifacts(created.id);
    expect(artifacts.audits.at(-1)).toMatchObject({
      action: 'RESERVATION_NO_SHOW',
      actorUserId: null,
    });
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CONFIRMED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_NO_SHOW,
      REMINDER_RECONCILE_EVENT,
    ]);
  });

  it('marks reminder delivery transactionally without duplicate delivery or jobs', async () => {
    const created = await createInternalReservation({
      guestName: 'Reminder Delivery Guest',
      guestPhone: uniquePhone('12'),
      startsAt: '2031-08-28T23:00:00.000Z',
      partySize: 2,
      channel: Channel.SMS,
    });
    const processor = reminderProcessor();
    const twilio = app.get(TwilioService);
    const configuredSpy = jest
      .spyOn(twilio, 'isConfigured', 'get')
      .mockReturnValue(true);
    const sendSpy = jest
      .spyOn(twilio, 'sendMessage')
      .mockResolvedValue(`SM-reminder-${testId}`);
    const job = {
      name: 'send-reminder',
      data: {
        reservationId: created.id,
        occurrenceStartsAt: '2031-08-28T23:00:00.000Z',
        occurrenceDurationMinutes: 60,
      },
    } as Job<ReminderJobData>;

    try {
      await reminders.reconcileForReservation(
        await prisma.reservation.findUniqueOrThrow({
          where: { id: created.id },
        }),
      );
      await processor.process(job);

      const marked = await prisma.reservation.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(marked.reminderSentAt).toBeInstanceOf(Date);
      const artifacts = await mutationArtifacts(created.id);
      expect(artifacts.audits.at(-1)).toMatchObject({
        action: 'RESERVATION_REMINDER_SENT',
        actorUserId: null,
      });
      expectOutboxTypes(artifacts.outboxTypes, [
        DOMAIN_EVENTS.RESERVATION_REQUESTED,
        REMINDER_RECONCILE_EVENT,
        DOMAIN_EVENTS.RESERVATION_REMINDER_SENT,
        REMINDER_RECONCILE_EVENT,
      ]);

      await processor.process(job);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      const afterDuplicate = await mutationArtifacts(created.id);
      expect(afterDuplicate.audits).toHaveLength(artifacts.audits.length);
      expect(afterDuplicate.outbox).toHaveLength(artifacts.outbox.length);

      await reminders.reconcileForReservation(marked);
      await expect(reminderJobNames(created.id)).resolves.toEqual([
        'auto-no-show',
      ]);
    } finally {
      configuredSpy.mockRestore();
      sendSpy.mockRestore();
      await removeReminderJobs(created.id);
    }
  });

  it('fences a claimed old reminder so the rescheduled occurrence is delivered once', async () => {
    const oldStartsAt = '2031-08-29T20:00:00.000Z';
    const newStartsAt = '2031-08-30T20:00:00.000Z';
    const created = await createInternalReservation({
      guestName: 'Occurrence Fence Guest',
      guestPhone: uniquePhone('15'),
      startsAt: oldStartsAt,
      partySize: 2,
      channel: Channel.SMS,
    });
    const processor = reminderProcessor();
    const application = app.get<ReservationApplicationService>(
      ReservationApplicationService,
    );
    const gate = deferred();
    const eligibilitySpy = jest
      .spyOn(application, 'isCurrentReminderOccurrence')
      .mockImplementationOnce(async () => {
        gate.reached();
        await gate.release;
        return true;
      });
    const twilio = app.get(TwilioService);
    const configuredSpy = jest
      .spyOn(twilio, 'isConfigured', 'get')
      .mockReturnValue(true);
    const sendSpy = jest
      .spyOn(twilio, 'sendMessage')
      .mockResolvedValue(`SM-fence-${testId}`);
    const claimedOldJob = {
      name: 'send-reminder',
      data: {
        reservationId: created.id,
        occurrenceStartsAt: oldStartsAt,
        occurrenceDurationMinutes: 60,
      },
    } as Job<ReminderJobData>;

    try {
      const oldAttempt = processor.process(claimedOldJob);
      await gate.wait;
      await request(app.getHttpServer())
        .patch(
          `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${created.id}`,
        )
        .set('Cookie', cookie)
        .send({ startsAt: newStartsAt })
        .expect(200);

      gate.resume();
      await oldAttempt;
      expect(sendSpy).not.toHaveBeenCalled();
      await expect(
        prisma.reservation.findUniqueOrThrow({ where: { id: created.id } }),
      ).resolves.toMatchObject({
        reminderSentAt: null,
        startsAt: new Date(newStartsAt),
      });

      await processor.process({
        name: 'send-reminder',
        data: {
          reservationId: created.id,
          occurrenceStartsAt: newStartsAt,
          occurrenceDurationMinutes: 60,
        },
      } as Job<ReminderJobData>);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      const delivered = await prisma.reservation.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(delivered.reminderSentAt).toBeInstanceOf(Date);
    } finally {
      eligibilitySpy.mockRestore();
      configuredSpy.mockRestore();
      sendSpy.mockRestore();
      await removeReminderJobs(created.id);
    }
  });

  it('auto-cancels a requested reservation and releases its table', async () => {
    const startsAt = '2031-08-29T23:00:00.000Z';
    const created = await createInternalReservation({
      guestName: 'Auto Cancel Guest',
      guestPhone: uniquePhone('13'),
      startsAt,
      partySize: 2,
    });
    const processor = reminderProcessor();
    await reminders.reconcileForReservation(
      await prisma.reservation.findUniqueOrThrow({
        where: { id: created.id },
      }),
    );

    await processor.process({
      name: 'auto-no-show',
      data: {
        reservationId: created.id,
        occurrenceStartsAt: '2031-08-29T23:00:00.000Z',
        occurrenceDurationMinutes: 60,
      },
    } as Job<ReminderJobData>);

    const cancelled = await prisma.reservation.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(cancelled.status).toBe(ReservationStatus.CANCELLED);
    const replacement = await createInternalReservation({
      guestName: 'Released Table Guest',
      guestPhone: uniquePhone('14'),
      startsAt,
      partySize: 2,
    });
    expect(replacement.tableId).toBe(created.tableId);

    const artifacts = await mutationArtifacts(created.id);
    expect(artifacts.audits.at(-1)).toMatchObject({
      action: 'RESERVATION_CANCELLED',
      actorUserId: null,
    });
    expectOutboxTypes(artifacts.outboxTypes, [
      DOMAIN_EVENTS.RESERVATION_REQUESTED,
      REMINDER_RECONCILE_EVENT,
      DOMAIN_EVENTS.RESERVATION_CANCELLED,
      REMINDER_RECONCILE_EVENT,
    ]);
    expect(
      artifacts.outbox
        .filter(({ eventType }) => eventType === REMINDER_RECONCILE_EVENT)
        .map(({ version }) => version)
        .sort((left, right) => left - right),
    ).toEqual([1, 2]);

    await reminders.reconcileForReservation(cancelled);
    await expect(reminderJobNames(created.id)).resolves.toEqual([]);
  });

  it('rejects unsigned chatbot requests before the booking flow can mutate', async () => {
    const guestPhone = uniquePhone('4');
    await request(app.getHttpServer())
      .post('/api/channels/twilio/messages')
      .send({
        From: `whatsapp:${guestPhone}`,
        To: `whatsapp:${twilioPhoneNumber}`,
        Body: 'Reservar',
        MessageSid: `SM-${testId}`,
      })
      .expect(503);

    await expect(
      prisma.reservation.findFirst({
        where: { restaurantId, guest: { phone: guestPhone } },
      }),
    ).resolves.toBeNull();
  });

  it('keeps voice reminder callbacks unavailable while Twilio ingress is disabled', async () => {
    const guestPhone = uniquePhone('5');
    const startsAtLocal = tomorrowAtNoon();
    const created = await createInternalReservation({
      guestName: 'Call Guest',
      guestPhone,
      startsAt: localDateTimeToUtc(startsAtLocal, timezone).toISOString(),
      partySize: 2,
      channel: Channel.PHONE,
    });

    await request(app.getHttpServer())
      .post('/api/channels/twilio/voice/reminder/menu')
      .send({
        CallSid: `CA-confirm-${testId}`,
        From: guestPhone,
        To: twilioPhoneNumber,
        Digits: '1',
      })
      .expect(503);

    await expect(reservationStatus(created.id)).resolves.toBe(
      ReservationStatus.REQUESTED,
    );
  });

  async function createInternalReservation(input: {
    guestName: string;
    guestPhone: string;
    startsAt: string;
    partySize: number;
    tableId?: string;
    channel?: Channel;
    status?: ReservationStatus;
  }): Promise<ReservationHttpBody> {
    const response = await request(app.getHttpServer())
      .post(`/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations`)
      .set('Cookie', cookie)
      .send(input)
      .expect(201);
    return response.body as ReservationHttpBody;
  }

  async function transition(
    reservationId: string,
    status: ReservationStatus,
  ): Promise<ReservationHttpBody> {
    const response = await request(app.getHttpServer())
      .post(
        `/api/tenants/${tenantId}/restaurants/${restaurantId}/reservations/${reservationId}/transition`,
      )
      .set('Cookie', cookie)
      .send({ status })
      .expect(201);
    return response.body as ReservationHttpBody;
  }

  async function mutationArtifacts(reservationId: string) {
    const [audits, outbox] = await Promise.all([
      prisma.auditEvent.findMany({
        where: { tenantId, targetId: reservationId },
        orderBy: { occurredAt: 'asc' },
      }),
      prisma.outboxEvent.findMany({
        where: { aggregateType: 'Reservation', aggregateId: reservationId },
        orderBy: { occurredAt: 'asc' },
      }),
    ]);
    return {
      audits,
      outbox,
      outboxTypes: outbox.map(({ eventType }) => eventType),
    };
  }

  function hasCompatibleEnvelope(event: {
    eventId: string | null;
    eventType: string | null;
    aggregateType: string | null;
    aggregateId: string | null;
    occurredAt: Date | null;
    version: number;
  }): boolean {
    return (
      typeof event.eventId === 'string' &&
      typeof event.eventType === 'string' &&
      event.aggregateType === 'Reservation' &&
      typeof event.aggregateId === 'string' &&
      event.occurredAt instanceof Date &&
      event.version >= 1
    );
  }

  function expectOutboxTypes(
    actual: Array<string | null>,
    expected: string[],
  ): void {
    expect(actual.map((eventType) => eventType ?? '<null>').sort()).toEqual(
      [...expected].sort(),
    );
  }

  async function activeReservationsWithoutTables(): Promise<number> {
    return prisma.reservation.count({
      where: {
        restaurantId,
        status: {
          in: [ReservationStatus.REQUESTED, ReservationStatus.CONFIRMED],
        },
        tableId: null,
      },
    });
  }

  async function reservationStatus(reservationId: string) {
    const reservation = await prisma.reservation.findUniqueOrThrow({
      where: { id: reservationId },
      select: { status: true },
    });
    return reservation.status;
  }

  async function reminderJobNames(reservationId: string): Promise<string[]> {
    const jobs = await reminderQueue.getJobs(['active', 'delayed', 'waiting']);
    return jobs
      .filter((job) => job.data.reservationId === reservationId)
      .map(({ name }) => name)
      .sort();
  }

  async function removeReminderJobs(reservationId: string): Promise<void> {
    await Promise.all([
      reminderQueue.remove(`reminder-${reservationId}`),
      reminderQueue.remove(`no-show-${reservationId}`),
    ]);
  }

  function reminderProcessor(): RemindersProcessor {
    return new RemindersProcessor(
      prisma,
      app.get(ChannelsService),
      app.get(TwilioService),
      app.get(ReservationApplicationService),
      app.get(DomainEventsService),
    );
  }

  function deferred() {
    let resume: () => void = () => undefined;
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let reached: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      reached = resolve;
    });
    return { release, wait, reached, resume };
  }

  function tomorrowAtNoon(): string {
    const futureLocalDate = toLocalMinute(
      new Date(Date.now() + 30 * 60 * 60_000),
      timezone,
    ).slice(0, 10);
    return `${futureLocalDate}T12:00`;
  }

  function uniquePhone(suffix: string): string {
    const digits = testId.replace(/\D/g, '').slice(-7).padStart(7, '0');
    return `+5939${digits}${suffix}`;
  }
});
