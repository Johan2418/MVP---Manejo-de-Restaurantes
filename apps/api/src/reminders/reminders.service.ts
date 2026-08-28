import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Reservation } from '@prisma/client';
import { ACTIVE_RESERVATION_STATUSES } from '@reservas/shared';
import { PrismaService } from '../prisma/prisma.service';

/** Grace period after a reservation ends before auto-no-show runs. */
export const NO_SHOW_GRACE_MINUTES = 30;

const ACTIVE = [...ACTIVE_RESERVATION_STATUSES];

export type ReminderJobData = {
  reservationId: string;
  occurrenceStartsAt: string;
  occurrenceDurationMinutes: number;
};

@Injectable()
export class RemindersService {
  constructor(
    @InjectQueue('reminders') private readonly queue: Queue,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Replaces stale jobs with the jobs implied by the current reservation row.
   * A delivered reminder suppresses only the reminder job; active reservations
   * still retain their auto-no-show job.
   */
  async reconcileForReservation(reservation: Reservation) {
    await this.removeForReservation(reservation.id);
    await this.scheduleForReservation(reservation);
  }

  private async scheduleForReservation(reservation: Reservation) {
    if (!ACTIVE.includes(reservation.status)) return;

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: reservation.restaurantId },
    });
    if (!restaurant) return;

    const now = Date.now();
    if (!reservation.reminderSentAt) {
      const remindAt =
        reservation.startsAt.getTime() -
        restaurant.reminderHoursBefore * 3_600_000;
      await this.queue.add(
        'send-reminder',
        this.jobData(reservation),
        this.jobOptions(
          `reminder-${reservation.id}`,
          Math.max(0, remindAt - now),
        ),
      );
    }

    const noShowAt =
      reservation.startsAt.getTime() +
      reservation.durationMinutes * 60_000 +
      NO_SHOW_GRACE_MINUTES * 60_000;

    await this.queue.add(
      'auto-no-show',
      this.jobData(reservation),
      this.jobOptions(
        `no-show-${reservation.id}`,
        Math.max(0, noShowAt - now) + 1_000,
      ),
    );
  }

  /** Removes pending jobs for a reservation. */
  async removeForReservation(reservationId: string) {
    await Promise.all([
      this.queue.remove(`reminder-${reservationId}`),
      this.queue.remove(`no-show-${reservationId}`),
    ]);
  }

  /** Shared job retry and retention options. */
  private jobOptions(jobId: string, delay: number) {
    return {
      jobId,
      delay,
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 60_000 },
      removeOnComplete: { age: 86_400, count: 1_000 },
      removeOnFail: { age: 86_400 },
    };
  }

  private jobData(reservation: Reservation): ReminderJobData {
    return {
      reservationId: reservation.id,
      occurrenceStartsAt: reservation.startsAt.toISOString(),
      occurrenceDurationMinutes: reservation.durationMinutes,
    };
  }
}
