import { Channel, ReservationStatus } from '@prisma/client';
import type { Job } from 'bullmq';
import { ChannelsService } from '../channels/channels.service';
import { DomainEventsService } from '../domain-events/domain-events.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReservationApplicationService } from '../reservations/reservation-application.service';
import { TwilioService } from '../channels/twilio.service';
import { RemindersProcessor } from './reminders.processor';

describe('RemindersProcessor occurrence fence', () => {
  const occurrence = '2099-08-17T17:00:00.000Z';
  const rescheduledOccurrence = '2099-08-17T20:00:00.000Z';

  it('does not send or mark an old reminder job after the reservation is rescheduled', async () => {
    const fixture = createFixture(rescheduledOccurrence);
    fixture.reservations.isCurrentReminderOccurrence.mockResolvedValue(false);
    const processor = createProcessor(fixture);

    await processor.process(
      job('send-reminder', {
        reservationId: 'reservation-1',
        occurrenceStartsAt: occurrence,
        occurrenceDurationMinutes: 90,
      }),
    );

    expect(fixture.channels.sendToGuest).not.toHaveBeenCalled();
    expect(fixture.channels.sendVoiceReminder).not.toHaveBeenCalled();
    expect(fixture.reservations.markReminderSent).not.toHaveBeenCalled();
    expect(fixture.domainEvents.emitCommitted).not.toHaveBeenCalled();
  });

  it('does not send or mark a job that is rescheduled after its initial eligibility check', async () => {
    const fixture = createFixture(occurrence);
    const gate = deferred();
    fixture.reservations.isCurrentReminderOccurrence.mockImplementationOnce(
      async () => {
        gate.reached();
        await gate.release;
        return true;
      },
    );
    fixture.reservations.deliverReminderForOccurrence.mockImplementation(
      async (
        input: { expectedStartsAt: Date },
        _context: object,
        deliver: () => Promise<void>,
      ) => {
        if (
          input.expectedStartsAt.getTime() !==
          fixture.reservation.startsAt.getTime()
        ) {
          return false;
        }
        await deliver();
        return true;
      },
    );
    const processor = createProcessor(fixture);

    const attempt = processor.process(
      job('send-reminder', {
        reservationId: 'reservation-1',
        occurrenceStartsAt: occurrence,
        occurrenceDurationMinutes: 90,
      }),
    );
    await gate.wait;
    fixture.reservation.startsAt = new Date(rescheduledOccurrence);
    gate.resume();
    await attempt;

    expect(fixture.channels.sendToGuest).not.toHaveBeenCalled();
    expect(fixture.channels.sendVoiceReminder).not.toHaveBeenCalled();
    expect(fixture.reservations.markReminderSent).not.toHaveBeenCalled();
    expect(fixture.domainEvents.emitCommitted).not.toHaveBeenCalled();
  });

  it('sends and marks a current reminder occurrence exactly once', async () => {
    const fixture = createFixture(occurrence);
    fixture.reservations.isCurrentReminderOccurrence.mockResolvedValue(true);
    fixture.reservations.deliverReminderForOccurrence.mockImplementation(
      async (
        _input: object,
        _context: object,
        deliver: () => Promise<void>,
      ) => {
        await deliver();
        return true;
      },
    );
    const processor = createProcessor(fixture);

    await processor.process(
      job('send-reminder', {
        reservationId: 'reservation-1',
        occurrenceStartsAt: occurrence,
        occurrenceDurationMinutes: 90,
      }),
    );

    expect(fixture.channels.sendToGuest).toHaveBeenCalledTimes(1);
    expect(
      fixture.reservations.deliverReminderForOccurrence,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'reservation-1',
        expectedStartsAt: new Date(occurrence),
      }),
      expect.any(Object),
      expect.any(Function),
    );
    expect(fixture.domainEvents.emitCommitted).toHaveBeenCalledTimes(1);
  });

  it('does not apply a stale no-show job to a rescheduled occurrence', async () => {
    const fixture = createFixture(rescheduledOccurrence);
    fixture.reservation.status = ReservationStatus.CONFIRMED;
    fixture.reservations.isCurrentReminderOccurrence.mockResolvedValue(false);
    const processor = createProcessor(fixture);

    await processor.process(
      job('auto-no-show', {
        reservationId: 'reservation-1',
        occurrenceStartsAt: occurrence,
        occurrenceDurationMinutes: 90,
      }),
    );

    expect(fixture.reservations.markNoShow).not.toHaveBeenCalled();
    expect(fixture.domainEvents.emitCommitted).not.toHaveBeenCalled();
  });

  it.each([
    [ReservationStatus.CONFIRMED, 'markNoShow'],
    [ReservationStatus.REQUESTED, 'cancel'],
  ] as const)(
    'does not %s the current reservation when an old no-show job resumes',
    async (status, operation) => {
      const fixture = createFixture(occurrence);
      fixture.reservation.status = status;
      const gate = deferred();
      fixture.reservations.isCurrentReminderOccurrence.mockImplementationOnce(
        async () => {
          gate.reached();
          await gate.release;
          return true;
        },
      );
      fixture.reservations.markNoShow.mockImplementation(
        (input: { expectedStartsAt?: Date }) => {
          if (
            input.expectedStartsAt &&
            input.expectedStartsAt.getTime() !==
              fixture.reservation.startsAt.getTime()
          ) {
            return Promise.resolve(false);
          }
          fixture.reservation.status = ReservationStatus.NO_SHOW;
          return Promise.resolve(true);
        },
      );
      fixture.reservations.cancel.mockImplementation(
        (input: { expectedStartsAt?: Date }) => {
          if (
            input.expectedStartsAt &&
            input.expectedStartsAt.getTime() !==
              fixture.reservation.startsAt.getTime()
          ) {
            return Promise.resolve(false);
          }
          fixture.reservation.status = ReservationStatus.CANCELLED;
          return Promise.resolve(true);
        },
      );
      const processor = createProcessor(fixture);

      const attempt = processor.process(
        job('auto-no-show', {
          reservationId: 'reservation-1',
          occurrenceStartsAt: occurrence,
          occurrenceDurationMinutes: 90,
        }),
      );
      await gate.wait;
      fixture.reservation.startsAt = new Date(rescheduledOccurrence);
      gate.resume();
      await attempt;

      expect(fixture.reservation.status).toBe(status);
      expect(fixture.reservations[operation]).toHaveBeenCalledWith(
        expect.objectContaining({ expectedStartsAt: new Date(occurrence) }),
      );
      expect(fixture.domainEvents.emitCommitted).not.toHaveBeenCalled();
    },
  );

  it.each([
    [ReservationStatus.CONFIRMED, 'markNoShow'],
    [ReservationStatus.REQUESTED, 'cancel'],
  ] as const)(
    'does not %s the reservation after a duration-only occurrence update',
    async (status, operation) => {
      const fixture = createFixture(occurrence);
      fixture.reservation.status = status;
      const gate = deferred();
      fixture.reservations.isCurrentReminderOccurrence.mockImplementationOnce(
        async () => {
          gate.reached();
          await gate.release;
          return true;
        },
      );
      fixture.reservations.markNoShow.mockImplementation(
        (input: { expectedDurationMinutes?: number }) => {
          if (
            input.expectedDurationMinutes !== undefined &&
            input.expectedDurationMinutes !==
              fixture.reservation.durationMinutes
          ) {
            return Promise.resolve(false);
          }
          fixture.reservation.status = ReservationStatus.NO_SHOW;
          return Promise.resolve(true);
        },
      );
      fixture.reservations.cancel.mockImplementation(
        (input: { expectedDurationMinutes?: number }) => {
          if (
            input.expectedDurationMinutes !== undefined &&
            input.expectedDurationMinutes !==
              fixture.reservation.durationMinutes
          ) {
            return Promise.resolve(false);
          }
          fixture.reservation.status = ReservationStatus.CANCELLED;
          return Promise.resolve(true);
        },
      );
      const processor = createProcessor(fixture);

      const attempt = processor.process(
        job('auto-no-show', {
          reservationId: 'reservation-1',
          occurrenceStartsAt: occurrence,
          occurrenceDurationMinutes: 90,
        }),
      );
      await gate.wait;
      fixture.reservation.durationMinutes = 120;
      gate.resume();
      await attempt;

      expect(fixture.reservation.status).toBe(status);
      expect(fixture.reservations[operation]).toHaveBeenCalledWith(
        expect.objectContaining({ expectedDurationMinutes: 90 }),
      );
      expect(fixture.domainEvents.emitCommitted).not.toHaveBeenCalled();
    },
  );
});

describe('RemindersProcessor voice degradation', () => {
  const occurrence = '2099-08-17T17:00:00.000Z';

  it.each([
    ['restaurant preference', Channel.PHONE, Channel.WHATSAPP],
    ['reservation origin', Channel.WHATSAPP, Channel.PHONE],
  ])(
    'never places a call when voice is disabled (%s)',
    async (_case, reminderChannel, reservationChannel) => {
      const fixture = createFixture(occurrence);
      fixture.reservation.restaurant.reminderChannel = reminderChannel;
      fixture.reservation.channel = reservationChannel;
      fixture.reservations.isCurrentReminderOccurrence.mockResolvedValue(true);
      fixture.reservations.deliverReminderForOccurrence.mockImplementation(
        async (
          _input: object,
          _context: object,
          deliver: () => Promise<void>,
        ) => {
          await deliver();
          return true;
        },
      );
      const processor = createProcessor(fixture);

      await processor.process(
        job('send-reminder', {
          reservationId: 'reservation-1',
          occurrenceStartsAt: occurrence,
          occurrenceDurationMinutes: 90,
        }),
      );

      // Los callbacks de voz devuelven 404: una llamada saliente dejaria al
      // cliente marcando 1 contra el vacio, con la reserva ya marcada como
      // recordada. Se degrada a mensaje en vez de romper el circuito.
      expect(fixture.channels.sendVoiceReminder).not.toHaveBeenCalled();
      expect(fixture.channels.sendToGuest).toHaveBeenCalledWith(
        'restaurant-1',
        'guest-1',
        Channel.WHATSAPP,
        expect.any(String),
      );
    },
  );
});

function job(
  name: 'send-reminder' | 'auto-no-show',
  data: {
    reservationId: string;
    occurrenceStartsAt: string;
    occurrenceDurationMinutes: number;
  },
) {
  return { name, data } as Job<typeof data>;
}

function createFixture(startsAt: string) {
  const reservation = {
    id: 'reservation-1',
    tenantId: 'tenant-1',
    restaurantId: 'restaurant-1',
    guestId: 'guest-1',
    startsAt: new Date(startsAt),
    durationMinutes: 90,
    partySize: 2,
    status: ReservationStatus.REQUESTED as ReservationStatus,
    channel: Channel.WHATSAPP as Channel,
    reminderSentAt: null,
    guest: { id: 'guest-1', name: 'Ana' },
    restaurant: {
      id: 'restaurant-1',
      name: 'Casa Prueba',
      timezone: 'UTC',
      reminderChannel: Channel.WHATSAPP as Channel,
    },
  };
  const prisma = {
    reservation: {
      findUnique: jest.fn().mockResolvedValue(reservation),
    },
  };
  const channels = {
    sendToGuest: jest.fn().mockResolvedValue(undefined),
    sendVoiceReminder: jest.fn().mockResolvedValue(undefined),
  };
  const twilio = { isConfigured: true };
  const reservations = {
    isCurrentReminderOccurrence: jest.fn(),
    deliverReminderForOccurrence: jest.fn(),
    markReminderSent: jest.fn(),
    markNoShow: jest.fn(),
    cancel: jest.fn(),
  };
  const domainEvents = { emitCommitted: jest.fn() };
  return {
    reservation,
    channels,
    reservations,
    domainEvents,
    prisma,
    twilio,
  };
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

function createProcessor(fixture: ReturnType<typeof createFixture>) {
  return new RemindersProcessor(
    fixture.prisma as unknown as PrismaService,
    fixture.channels as unknown as ChannelsService,
    fixture.twilio as TwilioService,
    fixture.reservations as unknown as ReservationApplicationService,
    fixture.domainEvents as unknown as DomainEventsService,
  );
}
