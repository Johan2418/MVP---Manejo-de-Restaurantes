import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Channel, ReservationStatus } from '@prisma/client';
import { DOMAIN_EVENTS, TenantId } from '@reservas/shared';
import { ChannelsService } from '../channels/channels.service';
import { TwilioService } from '../channels/twilio.service';
import { TWILIO_VOICE_ENABLED } from '../channels/voice-availability';
import { DomainEventsService } from '../domain-events/domain-events.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReservationApplicationService } from '../reservations/reservation-application.service';
import { type ReminderJobData } from './reminders.service';

/**
 * Worker de la cola `reminders` (Fase 3).
 * - `send-reminder`: envía el recordatorio por SMS/WhatsApp o por llamada IVR
 *   (según `reminderChannel` del restaurante), registra el mensaje/llamada en
 *   la conversación y marca `reminderSentAt`.
 * - `auto-no-show`: al terminar el turno, NO_SHOW si seguía confirmada o
 *   auto-cancelación si seguía sin confirmar.
 */
@Processor('reminders')
export class RemindersProcessor extends WorkerHost {
  private readonly logger = new Logger(RemindersProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly channels: ChannelsService,
    private readonly twilio: TwilioService,
    private readonly reservations: ReservationApplicationService,
    private readonly domainEvents: DomainEventsService,
  ) {
    super();
  }

  async process(job: Job<ReminderJobData>): Promise<void> {
    switch (job.name) {
      case 'send-reminder':
        return this.sendReminder(job);
      case 'auto-no-show':
        return this.autoNoShow(job);
      default:
        this.logger.warn(`Job desconocido: ${job.name}`);
    }
  }

  private async sendReminder(job: Job<ReminderJobData>) {
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: job.data.reservationId },
      include: { guest: true, restaurant: true },
    });
    if (!reservation || !reservation.guestId || !reservation.guest) return;
    const guestId = reservation.guestId;
    const guest = reservation.guest;
    if (
      reservation.status !== ReservationStatus.REQUESTED &&
      reservation.status !== ReservationStatus.CONFIRMED
    ) {
      return; // ya no está activa: nada que recordar
    }
    if (reservation.reminderSentAt) return; // ya se recordó

    if (!this.twilio.isConfigured) {
      this.logger.warn(
        `Recordatorio ${reservation.id} omitido: Twilio no configurado`,
      );
      return;
    }

    const channel = this.reminderChannelFor(
      reservation.restaurant,
      reservation,
    );
    const text = this.buildReminderText(
      reservation,
      guest.name,
      reservation.restaurant.name,
      reservation.restaurant.timezone,
    );

    const expectedStartsAt = new Date(job.data.occurrenceStartsAt);
    if (!Number.isFinite(expectedStartsAt.getTime())) {
      this.logger.warn(
        `Recordatorio ${reservation.id} omitido: fence inválido`,
      );
      return;
    }
    const expectedDurationMinutes = job.data.occurrenceDurationMinutes;
    if (!this.isValidDuration(expectedDurationMinutes)) {
      this.logger.warn(
        `Recordatorio ${reservation.id} omitido: fence de duración inválido`,
      );
      return;
    }
    const isCurrent = await this.reservations.isCurrentReminderOccurrence({
      tenantId: reservation.tenantId,
      restaurantId: reservation.restaurantId,
      reservationId: reservation.id,
      expectedStartsAt,
      expectedDurationMinutes,
      requireUnsentReminder: true,
    });
    if (!isCurrent) return;

    const sentAt = new Date();
    const marked = await this.reservations.deliverReminderForOccurrence(
      {
        tenantId: reservation.tenantId,
        restaurantId: reservation.restaurantId,
        reservationId: reservation.id,
        sentAt,
        expectedStartsAt,
        expectedDurationMinutes,
      },
      {
        auditMetadata: {
          restaurantId: reservation.restaurantId,
          channel,
          scheduledFor: reservation.startsAt.toISOString(),
          sentAt: sentAt.toISOString(),
        },
      },
      async () => {
        if (channel === Channel.PHONE) {
          // Recordatorio por llamada (IVR): 1 para confirmar, 2 para cancelar.
          await this.channels.sendVoiceReminder(
            reservation.restaurant,
            guest,
            text,
          );
          return;
        }
        await this.channels.sendToGuest(
          reservation.restaurantId,
          guestId,
          channel,
          text,
        );
      },
    );
    if (!marked) return;

    this.domainEvents.emitCommitted(
      DOMAIN_EVENTS.RESERVATION_REMINDER_SENT,
      reservation.tenantId as TenantId,
      {
        reservationId: reservation.id,
        channel,
        scheduledFor: reservation.startsAt.toISOString(),
      },
    );
  }

  private async autoNoShow(job: Job<ReminderJobData>) {
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: job.data.reservationId },
    });
    if (!reservation) return;

    const expectedStartsAt = new Date(job.data.occurrenceStartsAt);
    if (!Number.isFinite(expectedStartsAt.getTime())) {
      this.logger.warn(`No-show ${reservation.id} omitido: fence inválido`);
      return;
    }
    const expectedDurationMinutes = job.data.occurrenceDurationMinutes;
    if (!this.isValidDuration(expectedDurationMinutes)) {
      this.logger.warn(
        `No-show ${reservation.id} omitido: fence de duración inválido`,
      );
      return;
    }
    const isCurrent = await this.reservations.isCurrentReminderOccurrence({
      tenantId: reservation.tenantId,
      restaurantId: reservation.restaurantId,
      reservationId: reservation.id,
      expectedStartsAt,
      expectedDurationMinutes,
    });
    if (!isCurrent) return;

    if (reservation.status === ReservationStatus.CONFIRMED) {
      const markedNoShow = await this.reservations.markNoShow({
        tenantId: reservation.tenantId,
        restaurantId: reservation.restaurantId,
        reservationId: reservation.id,
        expectedStartsAt,
        expectedDurationMinutes,
      });
      if (!markedNoShow) return;
      this.domainEvents.emitCommitted(
        DOMAIN_EVENTS.RESERVATION_NO_SHOW,
        reservation.tenantId as TenantId,
        {
          reservationId: reservation.id,
          restaurantId: reservation.restaurantId,
        },
      );
      this.logger.log(`Reserva ${reservation.id} marcada como no-show`);
    } else if (reservation.status === ReservationStatus.REQUESTED) {
      const cancelled = await this.reservations.cancel({
        tenantId: reservation.tenantId,
        restaurantId: reservation.restaurantId,
        reservationId: reservation.id,
        reason: 'Automatically cancelled after the no-show grace period',
        expectedStartsAt,
        expectedDurationMinutes,
      });
      if (!cancelled) return;
      this.domainEvents.emitCommitted(
        DOMAIN_EVENTS.RESERVATION_CANCELLED,
        reservation.tenantId as TenantId,
        {
          reservationId: reservation.id,
          restaurantId: reservation.restaurantId,
        },
      );
      this.logger.log(
        `Reserva ${reservation.id} auto-cancelada (sin confirmar)`,
      );
    }
    // Otros estados: ya resuelta, no hacer nada.
  }

  /**
   * Canal del recordatorio: PHONE si el restaurante lo configuró así o si la
   * reserva llegó por teléfono; si no, SMS/WhatsApp según la preferencia del
   * restaurante (o el canal de origen de la reserva).
   *
   * Con el canal de voz apagado (`TWILIO_VOICE_ENABLED`), PHONE se degrada a
   * mensaje: la llamada se realizaría igual, pero sus callbacks responden 404,
   * así que el cliente marcaría 1 para confirmar sin que nada lo escuche —
   * y la reserva ya habría quedado marcada como recordada.
   */
  private reminderChannelFor(
    restaurant: { reminderChannel: Channel },
    reservation: { channel: Channel },
  ): Channel {
    const wantsPhone =
      restaurant.reminderChannel === Channel.PHONE ||
      reservation.channel === Channel.PHONE;
    if (wantsPhone) {
      if (TWILIO_VOICE_ENABLED) return Channel.PHONE;
      this.logger.warn(
        'Recordatorio por llamada degradado a mensaje: el canal de voz está deshabilitado',
      );
    }
    if (
      restaurant.reminderChannel === Channel.SMS ||
      restaurant.reminderChannel === Channel.WHATSAPP
    ) {
      return restaurant.reminderChannel;
    }
    return reservation.channel === Channel.SMS ? Channel.SMS : Channel.WHATSAPP;
  }

  private buildReminderText(
    reservation: {
      startsAt: Date;
      durationMinutes: number;
      partySize: number;
      status: ReservationStatus;
    },
    guestName: string,
    restaurantName: string,
    timezone: string,
  ): string {
    const when = reservation.startsAt.toLocaleString('es-EC', {
      timeZone: timezone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
    const state =
      reservation.status === ReservationStatus.CONFIRMED
        ? 'confirmada'
        : 'solicitada';
    return (
      `Estimado/a ${guestName}, le recordamos su reserva en ` +
      `${restaurantName} para el ${when} ` +
      `(${reservation.partySize} persona${reservation.partySize === 1 ? '' : 's'}). ` +
      `Estado: ${state}. Responda 1 para confirmar o 2 para cancelar.`
    );
  }

  private isValidDuration(durationMinutes: number): boolean {
    return Number.isInteger(durationMinutes) && durationMinutes > 0;
  }
}
