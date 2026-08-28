import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReservationStatus, type Reservation } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DOMAIN_EVENTS, type DomainEventName } from '@reservas/shared';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { REMINDER_RECONCILE_EVENT } from '../reminders/reminder-outbox.constants';
import { ReservationPolicyService } from './reservation-policy.service';
import type {
  ReservationCommand,
  ReservationDetailsUpdate,
  ReservationResult,
  RestaurantPolicy,
} from './reservation.types';

const ACTIVE_STATUSES: ReservationStatus[] = [
  ReservationStatus.REQUESTED,
  ReservationStatus.CONFIRMED,
];

type LockedTable = {
  id: string;
  capacity: number;
  isActive: boolean;
};

type Allocation = {
  tableId: string;
  startsAt: Date;
  durationMinutes: number;
};

export type ReservationMutationContext = {
  actorUserId?: string | null;
  auditAction?: string;
  auditMetadata?: Record<string, unknown>;
};

@Injectable()
export class ReservationApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: ReservationPolicyService,
    private readonly audit: AuditService,
  ) {}

  async create(
    command: ReservationCommand,
    context: ReservationMutationContext = {},
  ): Promise<ReservationResult> {
    try {
      return await this.prisma.$transaction(
        (transaction) =>
          this.createInTransaction(transaction, command, context),
        transactionOptions(),
      );
    } catch (error) {
      if (isExclusionConstraintError(error)) {
        return this.alternatives(command);
      }
      throw error;
    }
  }

  async createInTransaction(
    transaction: Prisma.TransactionClient,
    command: ReservationCommand,
    context: ReservationMutationContext = {},
  ): Promise<ReservationResult> {
    const initialStatus = command.initialStatus ?? ReservationStatus.REQUESTED;
    if (
      initialStatus !== ReservationStatus.REQUESTED &&
      initialStatus !== ReservationStatus.CONFIRMED
    ) {
      throw new BadRequestException(
        `Cannot create reservation in status ${initialStatus}`,
      );
    }

    const restaurant = await this.restaurantPolicy(
      transaction,
      command.tenantId,
      command.restaurantId,
    );
    const allocation = await this.allocate(transaction, command, restaurant);
    if (!allocation) return this.alternatives(command, undefined, transaction);
    const guest = await transaction.guest.upsert({
      where: {
        tenantId_phone: {
          tenantId: command.tenantId,
          phone: command.guest.phone,
        },
      },
      update: {
        name: command.guest.name,
        email: command.guest.email,
      },
      create: {
        tenantId: command.tenantId,
        name: command.guest.name,
        phone: command.guest.phone,
        email: command.guest.email,
      },
    });
    const created = await transaction.reservation.create({
      data: {
        tenantId: command.tenantId,
        restaurantId: command.restaurantId,
        guestId: guest.id,
        tableId: allocation.tableId,
        startsAt: allocation.startsAt,
        durationMinutes: allocation.durationMinutes,
        partySize: command.partySize,
        status: ReservationStatus.REQUESTED,
        channel: command.channel,
      },
    });
    await this.recordMutation(transaction, {
      tenantId: command.tenantId,
      reservation: created,
      actorUserId: context.actorUserId ?? null,
      action: context.auditAction ?? 'RESERVATION_CREATED',
      eventType: DOMAIN_EVENTS.RESERVATION_REQUESTED,
      metadata: context.auditMetadata ?? {
        restaurantId: command.restaurantId,
        status: created.status,
      },
    });
    if (initialStatus === ReservationStatus.REQUESTED)
      return reservedResult(created);

    const confirmed = await transaction.reservation.update({
      where: { id: created.id },
      data: { status: ReservationStatus.CONFIRMED },
    });
    await this.recordMutation(transaction, {
      tenantId: command.tenantId,
      reservation: confirmed,
      actorUserId: context.actorUserId ?? null,
      action: 'RESERVATION_CONFIRMED',
      eventType: DOMAIN_EVENTS.RESERVATION_CONFIRMED,
      metadata: {
        restaurantId: command.restaurantId,
        fromStatus: ReservationStatus.REQUESTED,
        toStatus: ReservationStatus.CONFIRMED,
      },
    });
    return reservedResult(confirmed);
  }

  async confirm(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
    },
    context: ReservationMutationContext = {},
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      if (current.status !== ReservationStatus.REQUESTED) {
        throw new BadRequestException(
          `Cannot confirm reservation in status ${current.status}`,
        );
      }
      const updated = await transaction.reservation.update({
        where: { id: current.id },
        data: { status: ReservationStatus.CONFIRMED },
      });
      await this.recordMutation(transaction, {
        tenantId: input.tenantId,
        reservation: updated,
        actorUserId: context.actorUserId ?? null,
        action: context.auditAction ?? 'RESERVATION_CONFIRMED',
        eventType: DOMAIN_EVENTS.RESERVATION_CONFIRMED,
        metadata: context.auditMetadata ?? {
          restaurantId: input.restaurantId,
          fromStatus: current.status,
          toStatus: updated.status,
        },
      });
      return updated;
    }, transactionOptions());
  }

  async cancel(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
      reason: string;
      expectedStartsAt?: Date;
      expectedDurationMinutes?: number;
    },
    context: ReservationMutationContext = {},
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      if (
        input.expectedStartsAt &&
        current.startsAt.getTime() !== input.expectedStartsAt.getTime()
      ) {
        return false;
      }
      if (
        input.expectedDurationMinutes !== undefined &&
        current.durationMinutes !== input.expectedDurationMinutes
      ) {
        return false;
      }
      if (!ACTIVE_STATUSES.includes(current.status)) {
        throw new BadRequestException(
          `Cannot cancel reservation in status ${current.status}`,
        );
      }
      const cancellationNote = `Cancellation reason: ${input.reason}`;
      const updated = await transaction.reservation.update({
        where: { id: current.id },
        data: {
          status: ReservationStatus.CANCELLED,
          cancelledAt: new Date(),
          internalNotes: current.internalNotes
            ? `${current.internalNotes}\n${cancellationNote}`
            : cancellationNote,
        },
      });
      await this.recordMutation(transaction, {
        tenantId: input.tenantId,
        reservation: updated,
        actorUserId: context.actorUserId ?? null,
        action: context.auditAction ?? 'RESERVATION_CANCELLED',
        eventType: DOMAIN_EVENTS.RESERVATION_CANCELLED,
        metadata: context.auditMetadata ?? {
          restaurantId: input.restaurantId,
          fromStatus: current.status,
          toStatus: updated.status,
        },
      });
      return true;
    }, transactionOptions());
  }

  async reschedule(
    command: ReservationCommand & { reservationId: string },
    context: ReservationMutationContext = {},
  ): Promise<ReservationResult> {
    try {
      const reservation = await this.prisma.$transaction(
        async (transaction) => {
          await this.lockReservation(transaction, command);
          const current = await this.tenantReservation(transaction, command);
          if (!ACTIVE_STATUSES.includes(current.status)) {
            throw new BadRequestException(
              `Cannot reschedule reservation in status ${current.status}`,
            );
          }
          const restaurant = await this.restaurantPolicy(
            transaction,
            command.tenantId,
            command.restaurantId,
          );
          const allocation = await this.allocate(
            transaction,
            command,
            restaurant,
            current.id,
          );
          if (!allocation) return null;
          const guest = await transaction.guest.upsert({
            where: {
              tenantId_phone: {
                tenantId: command.tenantId,
                phone: command.guest.phone,
              },
            },
            update: {
              name: command.guest.name,
              email: command.guest.email,
            },
            create: {
              tenantId: command.tenantId,
              name: command.guest.name,
              phone: command.guest.phone,
              email: command.guest.email,
            },
          });
          const updated = await transaction.reservation.update({
            where: { id: current.id },
            data: {
              guestId: guest.id,
              tableId: allocation.tableId,
              startsAt: allocation.startsAt,
              durationMinutes: allocation.durationMinutes,
              partySize: command.partySize,
              channel: command.channel,
              reminderSentAt: null,
            },
          });
          await this.recordMutation(transaction, {
            tenantId: command.tenantId,
            reservation: updated,
            actorUserId: context.actorUserId ?? null,
            action: context.auditAction ?? 'RESERVATION_RESCHEDULED',
            eventType: DOMAIN_EVENTS.RESERVATION_RESCHEDULED,
            metadata: context.auditMetadata ?? {
              restaurantId: command.restaurantId,
              status: updated.status,
            },
          });
          return updated;
        },
        transactionOptions(),
      );
      if (!reservation) {
        return this.alternatives(command, command.reservationId);
      }
      return reservedResult(reservation);
    } catch (error) {
      if (isExclusionConstraintError(error)) {
        return this.alternatives(command, command.reservationId);
      }
      throw error;
    }
  }

  async updateDetails(
    input: ReservationDetailsUpdate,
    context: ReservationMutationContext = {},
  ): Promise<ReservationResult> {
    try {
      const reservation = await this.prisma.$transaction(
        async (transaction) => {
          await this.lockReservation(transaction, input);
          const current = await this.tenantReservation(transaction, input);
          if (!ACTIVE_STATUSES.includes(current.status)) {
            throw new BadRequestException(
              `Cannot update reservation in status ${current.status}`,
            );
          }
          if (!current.tableId) {
            throw new Error(`Active reservation ${current.id} has no table`);
          }

          const restaurant = await this.restaurantPolicy(
            transaction,
            input.tenantId,
            input.restaurantId,
          );
          const startsAt =
            input.startsAt ??
            (input.startsAtLocal
              ? this.policy.toUtc(input.startsAtLocal, restaurant.timezone)
              : current.startsAt);
          const durationMinutes =
            input.durationMinutes ?? current.durationMinutes;
          const partySize = input.partySize ?? current.partySize;
          const allocationChanged =
            input.startsAt !== undefined ||
            input.startsAtLocal !== undefined ||
            input.durationMinutes !== undefined ||
            input.partySize !== undefined ||
            input.tableId !== undefined;
          const allocation = allocationChanged
            ? await this.allocateDetails(
                transaction,
                {
                  restaurantId: input.restaurantId,
                  startsAt,
                  durationMinutes,
                  partySize,
                  requestedTableId: input.tableId,
                  currentTableId: current.tableId,
                },
                restaurant,
                current.id,
              )
            : {
                tableId: current.tableId,
                startsAt,
                durationMinutes,
              };
          if (!allocation) return null;

          const updated = await transaction.reservation.update({
            where: { id: current.id },
            data: {
              startsAt: allocation.startsAt,
              durationMinutes: allocation.durationMinutes,
              partySize,
              tableId: allocation.tableId,
              ...(input.customerNotes !== undefined
                ? { customerNotes: input.customerNotes }
                : {}),
              ...(input.internalNotes !== undefined
                ? { internalNotes: input.internalNotes }
                : {}),
              ...(input.startsAt !== undefined ||
              input.startsAtLocal !== undefined ||
              input.durationMinutes !== undefined
                ? { reminderSentAt: null }
                : {}),
            },
          });
          await this.recordMutation(transaction, {
            tenantId: input.tenantId,
            reservation: updated,
            actorUserId: context.actorUserId ?? null,
            action: context.auditAction ?? 'RESERVATION_UPDATED',
            eventType: DOMAIN_EVENTS.RESERVATION_RESCHEDULED,
            metadata: context.auditMetadata ?? {
              restaurantId: input.restaurantId,
              status: updated.status,
            },
          });
          return updated;
        },
        transactionOptions(),
      );
      if (!reservation) return this.detailsAlternatives(input);
      return reservedResult(reservation);
    } catch (error) {
      if (isExclusionConstraintError(error)) {
        return this.detailsAlternatives(input);
      }
      throw error;
    }
  }

  async complete(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
    },
    context: ReservationMutationContext = {},
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      if (current.status !== ReservationStatus.CONFIRMED) {
        throw new BadRequestException(
          `Cannot complete reservation in status ${current.status}`,
        );
      }
      const updated = await transaction.reservation.update({
        where: { id: current.id },
        data: {
          status: ReservationStatus.COMPLETED,
          completedAt: new Date(),
        },
      });
      if (current.guestId) {
        await transaction.guest.update({
          where: { id: current.guestId },
          data: { visits: { increment: 1 } },
        });
      }
      await this.recordMutation(transaction, {
        tenantId: input.tenantId,
        reservation: updated,
        actorUserId: context.actorUserId ?? null,
        action: context.auditAction ?? 'RESERVATION_COMPLETED',
        eventType: DOMAIN_EVENTS.RESERVATION_COMPLETED,
        metadata: context.auditMetadata ?? {
          restaurantId: input.restaurantId,
          fromStatus: current.status,
          toStatus: updated.status,
        },
      });
    }, transactionOptions());
  }

  async markNoShow(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
      expectedStartsAt?: Date;
      expectedDurationMinutes?: number;
    },
    context: ReservationMutationContext = {},
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      if (
        input.expectedStartsAt &&
        current.startsAt.getTime() !== input.expectedStartsAt.getTime()
      ) {
        return false;
      }
      if (
        input.expectedDurationMinutes !== undefined &&
        current.durationMinutes !== input.expectedDurationMinutes
      ) {
        return false;
      }
      if (current.status !== ReservationStatus.CONFIRMED) {
        throw new BadRequestException(
          `Cannot mark no-show in status ${current.status}`,
        );
      }
      const updated = await transaction.reservation.update({
        where: { id: current.id },
        data: {
          status: ReservationStatus.NO_SHOW,
          completedAt: new Date(),
        },
      });
      await this.recordMutation(transaction, {
        tenantId: input.tenantId,
        reservation: updated,
        actorUserId: context.actorUserId ?? null,
        action: context.auditAction ?? 'RESERVATION_NO_SHOW',
        eventType: DOMAIN_EVENTS.RESERVATION_NO_SHOW,
        metadata: context.auditMetadata ?? {
          restaurantId: input.restaurantId,
          fromStatus: current.status,
          toStatus: updated.status,
        },
      });
      return true;
    }, transactionOptions());
  }

  async markReminderSent(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
      sentAt: Date;
      expectedStartsAt: Date;
      expectedDurationMinutes: number;
    },
    context: ReservationMutationContext = {},
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      return this.markReminderSentWhileLocked(
        transaction,
        current,
        input,
        context,
      );
    }, transactionOptions());
  }

  async deliverReminderForOccurrence(
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
      sentAt: Date;
      expectedStartsAt: Date;
      expectedDurationMinutes: number;
    },
    context: ReservationMutationContext,
    deliver: () => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      if (!this.isEligibleReminderOccurrence(current, input)) {
        return false;
      }
      await deliver();
      return this.markReminderSentWhileLocked(
        transaction,
        current,
        input,
        context,
      );
    }, transactionOptions());
  }

  async isCurrentReminderOccurrence(input: {
    tenantId: string;
    restaurantId: string;
    reservationId: string;
    expectedStartsAt: Date;
    expectedDurationMinutes: number;
    requireUnsentReminder?: boolean;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      await this.lockReservation(transaction, input);
      const current = await this.tenantReservation(transaction, input);
      return (
        ACTIVE_STATUSES.includes(current.status) &&
        (!input.requireUnsentReminder || !current.reminderSentAt) &&
        current.startsAt.getTime() === input.expectedStartsAt.getTime() &&
        current.durationMinutes === input.expectedDurationMinutes
      );
    }, transactionOptions());
  }

  private async markReminderSentWhileLocked(
    transaction: Prisma.TransactionClient,
    current: Reservation,
    input: {
      tenantId: string;
      restaurantId: string;
      reservationId: string;
      sentAt: Date;
      expectedStartsAt: Date;
      expectedDurationMinutes: number;
    },
    context: ReservationMutationContext,
  ): Promise<boolean> {
    if (!this.isEligibleReminderOccurrence(current, input)) {
      return false;
    }
    const updated = await transaction.reservation.update({
      where: { id: current.id },
      data: { reminderSentAt: input.sentAt },
    });
    await this.recordMutation(transaction, {
      tenantId: input.tenantId,
      reservation: updated,
      actorUserId: context.actorUserId ?? null,
      action: context.auditAction ?? 'RESERVATION_REMINDER_SENT',
      eventType: DOMAIN_EVENTS.RESERVATION_REMINDER_SENT,
      metadata: context.auditMetadata ?? {
        restaurantId: input.restaurantId,
        sentAt: input.sentAt.toISOString(),
      },
    });
    return true;
  }

  private isEligibleReminderOccurrence(
    reservation: Reservation,
    expected: { expectedStartsAt: Date; expectedDurationMinutes: number },
  ): boolean {
    return (
      ACTIVE_STATUSES.includes(reservation.status) &&
      !reservation.reminderSentAt &&
      reservation.startsAt.getTime() === expected.expectedStartsAt.getTime() &&
      reservation.durationMinutes === expected.expectedDurationMinutes
    );
  }

  private async allocate(
    transaction: Prisma.TransactionClient,
    command: ReservationCommand,
    restaurant: RestaurantPolicy,
    excludeReservationId?: string,
  ): Promise<Allocation | null> {
    const startsAt = this.policy.toUtc(
      command.startsAtLocal,
      restaurant.timezone,
    );
    const durationMinutes =
      command.durationMinutes ?? restaurant.defaultDurationMinutes;
    this.policy.validate({
      restaurant,
      startsAt,
      partySize: command.partySize,
      durationMinutes,
    });
    const tables = await transaction.$queryRaw<LockedTable[]>(Prisma.sql`
      SELECT "id", "capacity", "isActive"
      FROM "tables"
      WHERE "restaurantId" = ${command.restaurantId}
        AND "isActive" = true
        AND "capacity" >= ${command.partySize}
      ORDER BY "capacity" ASC, "id" ASC
      FOR UPDATE
    `);
    if (tables.length === 0) return null;

    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
    const possibleConflicts = await transaction.reservation.findMany({
      where: {
        restaurantId: command.restaurantId,
        tableId: { in: tables.map((table) => table.id) },
        status: { in: ACTIVE_STATUSES },
        startsAt: { lt: endsAt },
        ...(excludeReservationId ? { id: { not: excludeReservationId } } : {}),
      },
      select: {
        tableId: true,
        startsAt: true,
        durationMinutes: true,
      },
    });
    const occupiedTableIds = new Set(
      possibleConflicts
        .filter(
          (reservation) =>
            reservation.startsAt.getTime() +
              reservation.durationMinutes * 60_000 >
            startsAt.getTime(),
        )
        .map((reservation) => reservation.tableId),
    );
    const table = tables.find(
      (candidate) => !occupiedTableIds.has(candidate.id),
    );
    if (!table) return null;
    return {
      tableId: table.id,
      startsAt,
      durationMinutes,
    };
  }

  private async allocateDetails(
    transaction: Prisma.TransactionClient,
    input: {
      restaurantId: string;
      startsAt: Date;
      durationMinutes: number;
      partySize: number;
      requestedTableId?: string;
      currentTableId: string;
    },
    restaurant: RestaurantPolicy,
    excludeReservationId: string,
  ): Promise<Allocation | null> {
    this.policy.validate({
      restaurant,
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes,
      partySize: input.partySize,
    });
    const requestedTableId = input.requestedTableId?.trim();
    const manuallySelected = Boolean(requestedTableId);
    const tables = manuallySelected
      ? await transaction.$queryRaw<LockedTable[]>(Prisma.sql`
          SELECT "id", "capacity", "isActive"
          FROM "tables"
          WHERE "id" = ${requestedTableId}
            AND "restaurantId" = ${input.restaurantId}
            AND "isActive" = true
          FOR UPDATE
        `)
      : await transaction.$queryRaw<LockedTable[]>(Prisma.sql`
          SELECT "id", "capacity", "isActive"
          FROM "tables"
          WHERE "restaurantId" = ${input.restaurantId}
            AND "isActive" = true
            AND "capacity" >= ${input.partySize}
          ORDER BY "capacity" ASC, "id" ASC
          FOR UPDATE
        `);
    if (manuallySelected && tables.length === 0) {
      throw new NotFoundException(
        `Table ${requestedTableId} not found or inactive`,
      );
    }
    if (manuallySelected && tables[0].capacity < input.partySize) {
      throw new BadRequestException(
        `Table ${requestedTableId} does not fit party size ${input.partySize}`,
      );
    }
    if (tables.length === 0) return null;

    const endsAt = new Date(
      input.startsAt.getTime() + input.durationMinutes * 60_000,
    );
    const possibleConflicts = await transaction.reservation.findMany({
      where: {
        restaurantId: input.restaurantId,
        tableId: { in: tables.map((table) => table.id) },
        status: { in: ACTIVE_STATUSES },
        startsAt: { lt: endsAt },
        id: { not: excludeReservationId },
      },
      select: {
        tableId: true,
        startsAt: true,
        durationMinutes: true,
      },
    });
    const occupiedTableIds = new Set(
      possibleConflicts
        .filter(
          (reservation) =>
            reservation.startsAt.getTime() +
              reservation.durationMinutes * 60_000 >
            input.startsAt.getTime(),
        )
        .map((reservation) => reservation.tableId),
    );
    const orderedTables = manuallySelected
      ? tables
      : [
          ...tables.filter((table) => table.id === input.currentTableId),
          ...tables.filter((table) => table.id !== input.currentTableId),
        ];
    const table = orderedTables.find(
      (candidate) => !occupiedTableIds.has(candidate.id),
    );
    if (!table) return null;
    return {
      tableId: table.id,
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes,
    };
  }

  private async alternatives(
    command: ReservationCommand,
    excludeReservationId?: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<ReservationResult> {
    const restaurant = await this.restaurantPolicy(
      client,
      command.tenantId,
      command.restaurantId,
    );
    const requestedStartsAt = this.policy.toUtc(
      command.startsAtLocal,
      restaurant.timezone,
    );
    const [tables, occupied] = await Promise.all([
      client.table.findMany({
        where: { restaurantId: command.restaurantId },
        select: { id: true, capacity: true, isActive: true },
      }),
      client.reservation.findMany({
        where: {
          restaurantId: command.restaurantId,
          status: { in: ACTIVE_STATUSES },
          tableId: { not: null },
          ...(excludeReservationId
            ? { id: { not: excludeReservationId } }
            : {}),
        },
        select: {
          tableId: true,
          startsAt: true,
          durationMinutes: true,
        },
      }),
    ]);
    return {
      kind: 'alternatives',
      slots: this.policy.alternatives({
        restaurant,
        requestedStartsAt,
        durationMinutes: command.durationMinutes,
        partySize: command.partySize,
        tables,
        occupied: occupied.flatMap((reservation) =>
          reservation.tableId
            ? [
                {
                  tableId: reservation.tableId,
                  startsAt: reservation.startsAt,
                  durationMinutes: reservation.durationMinutes,
                },
              ]
            : [],
        ),
      }),
    };
  }

  private async detailsAlternatives(
    input: ReservationDetailsUpdate,
  ): Promise<ReservationResult> {
    const current = await this.prisma.reservation.findFirst({
      where: {
        id: input.reservationId,
        tenantId: input.tenantId,
        restaurantId: input.restaurantId,
      },
    });
    if (!current) {
      throw new NotFoundException(
        `Reservation ${input.reservationId} not found`,
      );
    }
    const restaurant = await this.restaurantPolicy(
      this.prisma,
      input.tenantId,
      input.restaurantId,
    );
    const requestedStartsAt =
      input.startsAt ??
      (input.startsAtLocal
        ? this.policy.toUtc(input.startsAtLocal, restaurant.timezone)
        : current.startsAt);
    const [tables, occupied] = await Promise.all([
      this.prisma.table.findMany({
        where: { restaurantId: input.restaurantId },
        select: { id: true, capacity: true, isActive: true },
      }),
      this.prisma.reservation.findMany({
        where: {
          restaurantId: input.restaurantId,
          status: { in: ACTIVE_STATUSES },
          tableId: { not: null },
          id: { not: input.reservationId },
        },
        select: {
          tableId: true,
          startsAt: true,
          durationMinutes: true,
        },
      }),
    ]);
    return {
      kind: 'alternatives',
      slots: this.policy.alternatives({
        restaurant,
        requestedStartsAt,
        durationMinutes: input.durationMinutes ?? current.durationMinutes,
        partySize: input.partySize ?? current.partySize,
        tables,
        occupied: occupied.flatMap((reservation) =>
          reservation.tableId
            ? [
                {
                  tableId: reservation.tableId,
                  startsAt: reservation.startsAt,
                  durationMinutes: reservation.durationMinutes,
                },
              ]
            : [],
        ),
      }),
    };
  }

  private async restaurantPolicy(
    client: Prisma.TransactionClient | PrismaService,
    tenantId: string,
    restaurantId: string,
  ): Promise<RestaurantPolicy> {
    const restaurant = await client.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
      include: { openingHours: true },
    });
    if (!restaurant) {
      throw new NotFoundException(`Restaurant ${restaurantId} not found`);
    }
    return restaurant;
  }

  private async lockReservation(
    transaction: Prisma.TransactionClient,
    input: { tenantId: string; restaurantId: string; reservationId: string },
  ): Promise<void> {
    await transaction.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "reservations"
      WHERE "id" = ${input.reservationId}
        AND "tenantId" = ${input.tenantId}
        AND "restaurantId" = ${input.restaurantId}
      FOR UPDATE
    `);
  }

  private async tenantReservation(
    transaction: Prisma.TransactionClient,
    input: { tenantId: string; restaurantId: string; reservationId: string },
  ): Promise<Reservation> {
    const reservation = await transaction.reservation.findFirst({
      where: {
        id: input.reservationId,
        tenantId: input.tenantId,
        restaurantId: input.restaurantId,
      },
    });
    if (!reservation) {
      throw new NotFoundException(
        `Reservation ${input.reservationId} not found`,
      );
    }
    return reservation;
  }

  private async recordMutation(
    transaction: Prisma.TransactionClient,
    input: {
      tenantId: string;
      reservation: Reservation;
      actorUserId: string | null;
      action: string;
      eventType: DomainEventName;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    const occurredAt = new Date();
    const eventId = randomUUID();
    const payload = {
      reservationId: input.reservation.id,
      restaurantId: input.reservation.restaurantId,
      status: input.reservation.status,
      startsAt: input.reservation.startsAt.toISOString(),
      tableId: input.reservation.tableId,
    };
    await this.audit.record(
      {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: input.action,
        targetType: 'Reservation',
        targetId: input.reservation.id,
        metadata: input.metadata,
      },
      transaction,
    );
    await transaction.outboxEvent.create({
      data: {
        name: input.eventType,
        tenantId: input.tenantId,
        aggregateType: 'Reservation',
        aggregateId: input.reservation.id,
        eventId,
        eventType: input.eventType,
        occurredAt,
        version: 1,
        payload,
        status: 'QUEUED',
        availableAt: occurredAt,
      },
    });
    const latestReminderVersion = await transaction.outboxEvent.aggregate({
      where: {
        aggregateType: 'Reservation',
        aggregateId: input.reservation.id,
        eventType: REMINDER_RECONCILE_EVENT,
      },
      _max: { version: true },
    });
    const reminderVersion = (latestReminderVersion._max.version ?? 0) + 1;
    await transaction.outboxEvent.create({
      data: {
        name: REMINDER_RECONCILE_EVENT,
        tenantId: input.tenantId,
        aggregateType: 'Reservation',
        aggregateId: input.reservation.id,
        eventId: randomUUID(),
        eventType: REMINDER_RECONCILE_EVENT,
        occurredAt,
        version: reminderVersion,
        payload: { reservationId: input.reservation.id },
        status: 'QUEUED',
        availableAt: occurredAt,
      },
    });
  }
}

function transactionOptions() {
  return {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 5_000,
    timeout: 10_000,
  } as const;
}

function reservedResult(reservation: Reservation): ReservationResult {
  if (!reservation.tableId) {
    throw new Error(`Active reservation ${reservation.id} has no table`);
  }
  return {
    kind: 'reserved',
    reservationId: reservation.id,
    tableId: reservation.tableId,
  };
}

function isExclusionConstraintError(error: unknown): boolean {
  let serialized = '';
  try {
    serialized = JSON.stringify(error);
  } catch {
    serialized = '';
  }
  const message = error instanceof Error ? error.message : String(error);
  return /reservations_active_table_exclusion|23P01/i.test(
    `${message} ${serialized}`,
  );
}
