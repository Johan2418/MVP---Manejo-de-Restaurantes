import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ReservationStatus } from '@prisma/client';
import { DOMAIN_EVENTS, TenantId } from '@reservas/shared';
import { localDateStartToUtc, toLocalMinute } from '../common/dates';
import { DomainEventsService } from '../domain-events/domain-events.service';
import { PrismaService } from '../prisma/prisma.service';
import { TablesService } from '../tables/tables.service';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { TransitionReservationDto } from './dto/transition-reservation.dto';
import { UpdateReservationDto } from './dto/update-reservation.dto';
import { ReservationApplicationService } from './reservation-application.service';
import { ReservationPolicyService } from './reservation-policy.service';
import type { RestaurantPolicy } from './reservation.types';

const ACTIVE_STATUSES: ReservationStatus[] = [
  ReservationStatus.REQUESTED,
  ReservationStatus.CONFIRMED,
];

/**
 * Compatibility facade for the pre-pilot reservation API.
 *
 * Queries remain here so existing consumers keep their response shapes. Every
 * reservation state mutation delegates to ReservationApplicationService; this
 * class never writes a reservation row directly.
 */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tables: TablesService,
    private readonly application: ReservationApplicationService,
    private readonly domainEvents: DomainEventsService,
    private readonly policy: ReservationPolicyService,
  ) {}

  async listByDate(tenantId: string, restaurantId: string, date: string) {
    const restaurant = await this.tables.assertRestaurantInTenant(
      tenantId,
      restaurantId,
    );
    const { start, end } = restaurantLocalDayBounds(date, restaurant.timezone);
    return this.prisma.reservation.findMany({
      where: { restaurantId, startsAt: { gte: start, lt: end } },
      include: { guest: true, table: true },
      orderBy: { startsAt: 'asc' },
    });
  }

  async get(tenantId: string, restaurantId: string, reservationId: string) {
    const reservation = await this.prisma.reservation.findFirst({
      where: { id: reservationId, restaurantId, tenantId },
      include: { guest: true, table: true },
    });
    if (!reservation) {
      throw new NotFoundException(`Reserva ${reservationId} no encontrada`);
    }
    return reservation;
  }

  async create(
    tenantId: string,
    restaurantId: string,
    dto: CreateReservationDto,
    actorUserId: string | null = null,
  ) {
    const [restaurant, guest] = await Promise.all([
      this.restaurant(tenantId, restaurantId),
      this.guestForCreate(tenantId, dto),
    ]);
    const result = await this.application.create(
      {
        tenantId,
        restaurantId,
        guest,
        startsAtLocal: this.toRestaurantLocal(
          dto.startsAt,
          restaurant.timezone,
        ),
        partySize: dto.partySize,
        durationMinutes: dto.durationMinutes,
        channel: dto.channel ?? 'WEB',
        initialStatus: dto.status,
      },
      {
        actorUserId,
        auditAction: 'RESERVATION_CREATED',
        auditMetadata: {
          restaurantId,
          status: ReservationStatus.REQUESTED,
        },
      },
    );
    if (result.kind === 'alternatives') return result;

    this.emitCommitted(DOMAIN_EVENTS.RESERVATION_REQUESTED, tenantId, {
      reservationId: result.reservationId,
      restaurantId,
    });
    const reservation = await this.get(
      tenantId,
      restaurantId,
      result.reservationId,
    );
    if (reservation.status === ReservationStatus.CONFIRMED) {
      this.emitCommitted(DOMAIN_EVENTS.RESERVATION_CONFIRMED, tenantId, {
        reservationId: result.reservationId,
        restaurantId,
      });
    }

    return reservation;
  }

  async update(
    tenantId: string,
    restaurantId: string,
    reservationId: string,
    dto: UpdateReservationDto,
    actorUserId: string | null = null,
  ) {
    const current = await this.get(tenantId, restaurantId, reservationId);
    const startsAt = dto.startsAt ? this.parseInstant(dto.startsAt) : null;
    const changedFields = Object.entries(dto)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key)
      .sort();
    const result = await this.application.updateDetails(
      {
        tenantId,
        restaurantId,
        reservationId,
        startsAt: startsAt ?? undefined,
        durationMinutes: dto.durationMinutes,
        partySize: dto.partySize,
        tableId: dto.tableId,
        customerNotes: dto.customerNotes,
        internalNotes: dto.internalNotes,
      },
      {
        actorUserId,
        auditAction: 'RESERVATION_UPDATED',
        auditMetadata: { restaurantId, changedFields },
      },
    );
    if (result.kind === 'alternatives') return result;

    this.emitCommitted(DOMAIN_EVENTS.RESERVATION_RESCHEDULED, tenantId, {
      reservationId,
      restaurantId,
      startsAt: startsAt?.toISOString() ?? current.startsAt.toISOString(),
    });
    return this.get(tenantId, restaurantId, reservationId);
  }

  async transition(
    tenantId: string,
    restaurantId: string,
    reservationId: string,
    dto: TransitionReservationDto,
    actorUserId: string | null = null,
  ) {
    const current = await this.get(tenantId, restaurantId, reservationId);
    const target = dto.status;

    if (target === ReservationStatus.CONFIRMED) {
      await this.application.confirm(
        { tenantId, restaurantId, reservationId },
        {
          actorUserId,
          auditAction: 'RESERVATION_TRANSITIONED',
          auditMetadata: {
            restaurantId,
            fromStatus: current.status,
            toStatus: target,
          },
        },
      );
      this.emitCommitted(DOMAIN_EVENTS.RESERVATION_CONFIRMED, tenantId, {
        reservationId,
        restaurantId,
      });
    } else if (target === ReservationStatus.CANCELLED) {
      await this.application.cancel(
        {
          tenantId,
          restaurantId,
          reservationId,
          reason: 'Cancelled through the reservation transition endpoint',
        },
        {
          actorUserId,
          auditAction: 'RESERVATION_TRANSITIONED',
          auditMetadata: {
            restaurantId,
            fromStatus: current.status,
            toStatus: target,
          },
        },
      );
      this.emitCommitted(DOMAIN_EVENTS.RESERVATION_CANCELLED, tenantId, {
        reservationId,
        restaurantId,
      });
    } else if (target === ReservationStatus.COMPLETED) {
      await this.application.complete(
        { tenantId, restaurantId, reservationId },
        {
          actorUserId,
          auditAction: 'RESERVATION_TRANSITIONED',
          auditMetadata: {
            restaurantId,
            fromStatus: current.status,
            toStatus: target,
          },
        },
      );
      this.emitCommitted(DOMAIN_EVENTS.RESERVATION_COMPLETED, tenantId, {
        reservationId,
        restaurantId,
      });
    } else if (target === ReservationStatus.NO_SHOW) {
      await this.application.markNoShow(
        { tenantId, restaurantId, reservationId },
        {
          actorUserId,
          auditAction: 'RESERVATION_TRANSITIONED',
          auditMetadata: {
            restaurantId,
            fromStatus: current.status,
            toStatus: target,
          },
        },
      );
      this.emitCommitted(DOMAIN_EVENTS.RESERVATION_NO_SHOW, tenantId, {
        reservationId,
        restaurantId,
      });
    } else {
      throw new BadRequestException(
        `La transición a ${target} no está disponible en el servicio de aplicación de reservas`,
      );
    }

    return this.get(tenantId, restaurantId, reservationId);
  }

  async getAvailability(
    tenantId: string,
    restaurantId: string,
    date: string,
    partySize: number,
    duration?: number,
  ) {
    const restaurant = await this.restaurantPolicy(tenantId, restaurantId);
    const effectiveDuration = duration ?? restaurant.defaultDurationMinutes;
    const { start, end } = restaurantLocalDayBounds(date, restaurant.timezone);

    const tables = await this.prisma.table.findMany({
      where: { restaurantId, isActive: true, capacity: { gte: partySize } },
      orderBy: [{ zone: 'asc' }, { name: 'asc' }],
    });
    const reservations = await this.prisma.reservation.findMany({
      where: {
        restaurantId,
        status: { in: ACTIVE_STATUSES },
        tableId: { not: null },
        startsAt: { lt: end },
      },
    });
    const occupied = reservations
      .filter(
        (reservation) =>
          reservation.tableId &&
          reservation.startsAt.getTime() +
            reservation.durationMinutes * 60_000 >
            start.getTime(),
      )
      .map((reservation) => ({
        tableId: reservation.tableId as string,
        startsAt: reservation.startsAt,
        durationMinutes: reservation.durationMinutes,
      }));
    const tablesById = new Map(tables.map((table) => [table.id, table]));
    const slots = this.policy
      .alternatives({
        restaurant,
        requestedStartsAt: start,
        partySize,
        durationMinutes: effectiveDuration,
        tables,
        occupied,
        limit: Number.MAX_SAFE_INTEGER,
      })
      .map((slot) => {
        const table = tablesById.get(slot.tableId);
        if (!table) {
          throw new NotFoundException(`Mesa ${slot.tableId} no encontrada`);
        }
        return {
          tableId: table.id,
          tableName: table.name,
          zone: table.zone,
          capacity: table.capacity,
          startsAt: slot.startsAt.toISOString(),
        };
      });
    return { date, partySize, durationMinutes: effectiveDuration, slots };
  }

  private async restaurantPolicy(
    tenantId: string,
    restaurantId: string,
  ): Promise<RestaurantPolicy> {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
      include: {
        openingHours: {
          orderBy: [{ dayOfWeek: 'asc' }, { openTime: 'asc' }],
        },
      },
    });
    if (!restaurant) {
      throw new NotFoundException(`Restaurante ${restaurantId} no encontrado`);
    }
    return restaurant;
  }

  private async restaurant(tenantId: string, restaurantId: string) {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
    });
    if (!restaurant) {
      throw new NotFoundException(`Restaurante ${restaurantId} no encontrado`);
    }
    return restaurant;
  }

  private async guestForCreate(tenantId: string, dto: CreateReservationDto) {
    if (dto.guestId) {
      const guest = await this.prisma.guest.findFirst({
        where: { id: dto.guestId, tenantId },
      });
      if (!guest) {
        throw new NotFoundException(
          `Comensal ${dto.guestId} no encontrado en este tenant`,
        );
      }
      return {
        name: guest.name,
        phone: guest.phone,
        email: guest.email ?? undefined,
      };
    }
    if (!dto.guestName || !dto.guestPhone) {
      throw new BadRequestException(
        'Se requiere guestId o guestName + guestPhone',
      );
    }
    return { name: dto.guestName, phone: dto.guestPhone };
  }

  private toRestaurantLocal(startsAt: string, timezone: string): string {
    return toLocalMinute(this.parseInstant(startsAt), timezone);
  }

  private parseInstant(value: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('Fecha/hora de reserva inválida');
    }
    return parsed;
  }

  private emitCommitted(
    eventName:
      | typeof DOMAIN_EVENTS.RESERVATION_REQUESTED
      | typeof DOMAIN_EVENTS.RESERVATION_CONFIRMED
      | typeof DOMAIN_EVENTS.RESERVATION_CANCELLED
      | typeof DOMAIN_EVENTS.RESERVATION_RESCHEDULED
      | typeof DOMAIN_EVENTS.RESERVATION_COMPLETED
      | typeof DOMAIN_EVENTS.RESERVATION_NO_SHOW,
    tenantId: string,
    payload: Record<string, unknown>,
  ): void {
    this.domainEvents.emitCommitted(eventName, tenantId as TenantId, payload);
  }
}

function restaurantLocalDayBounds(
  date: string,
  timezone: string,
): { start: Date; end: Date } {
  const start = localDateStartToUtc(date, timezone);
  return {
    start,
    end: localDateStartToUtc(nextLocalDate(date), timezone),
  };
}

function nextLocalDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    throw new BadRequestException('La fecha debe usar el formato YYYY-MM-DD');
  }
  const next = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1),
  );
  return next.toISOString().slice(0, 10);
}
