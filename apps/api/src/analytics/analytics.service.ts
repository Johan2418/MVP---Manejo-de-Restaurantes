import { Injectable, NotFoundException } from '@nestjs/common';
import { Channel, ReservationStatus } from '@prisma/client';
import { ACTIVE_RESERVATION_STATUSES } from '@reservas/shared';
import { localDateStartToUtc, toLocalMinute } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';

const ACTIVE = [...ACTIVE_RESERVATION_STATUSES];

/** Ventana del informe de canales (días). */
const CHANNEL_WINDOW_DAYS = 30;

export interface ChannelReportRow {
  channel: Channel;
  total: number;
  requested: number;
  confirmed: number;
  cancelled: number;
  noShow: number;
  completed: number;
  /** % de las reservas del canal sobre el total del período. */
  sharePct: number;
}

/**
 * Fase 5 — Analítica.
 *
 * - Previsión de ocupación: comensales confirmados/solicitados por día frente
 *   a la capacidad total de mesas del restaurante (siguientes N días).
 * - Informe de canales: reservas y conversaciones por canal de origen en los
 *   últimos 30 días, con tasas de conversión, cancelación y no-show.
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(tenantId: string, restaurantId: string, days = 14) {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
    });
    if (!restaurant) {
      throw new NotFoundException(
        `Restaurante ${restaurantId} no encontrado en este tenant`,
      );
    }

    const tables = await this.prisma.table.findMany({
      where: { restaurantId, isActive: true },
      select: { capacity: true },
    });
    const capacity = tables.reduce((sum, t) => sum + t.capacity, 0);

    const now = new Date();
    const horizonDays = Math.min(Math.max(days, 1), 60);
    const timezone = restaurant.timezone;

    // ---- Previsión de ocupación (días locales DEL RESTAURANTE) ----
    //
    // Antes los días se derivaban de la hora local del servidor: con la API en
    // UTC y un restaurante en Ecuador, durante cinco horas de cada día el
    // informe atribuía las reservas al día equivocado.
    //
    // También se hacía una consulta por día dentro de un bucle (hasta 60). Se
    // pide el horizonte completo una sola vez y se agrupa en memoria.
    const todayKey = localDayKey(now, timezone);
    const dayKeys = Array.from({ length: horizonDays }, (_, i) =>
      addDaysToKey(todayKey, i),
    );
    const horizonStart = localDateStartToUtc(dayKeys[0], timezone);
    const horizonEnd = localDateStartToUtc(
      addDaysToKey(todayKey, horizonDays),
      timezone,
    );

    const horizonReservations = await this.prisma.reservation.findMany({
      where: {
        restaurantId,
        status: { in: ACTIVE },
        startsAt: { gte: horizonStart, lt: horizonEnd },
      },
      select: { startsAt: true, partySize: true },
    });

    const buckets = new Map<string, { count: number; covers: number }>(
      dayKeys.map((key) => [key, { count: 0, covers: 0 }]),
    );
    for (const reservation of horizonReservations) {
      const bucket = buckets.get(localDayKey(reservation.startsAt, timezone));
      if (!bucket) continue;
      bucket.count += 1;
      bucket.covers += reservation.partySize;
    }

    const occupancy = dayKeys.map((dateKey) => {
      const bucket = buckets.get(dateKey) ?? { count: 0, covers: 0 };
      return {
        date: dateKey,
        label: labelForDayKey(dateKey),
        count: bucket.count,
        covers: bucket.covers,
        occupancyPct:
          capacity > 0 ? Math.round((bucket.covers / capacity) * 100) : 0,
      };
    });

    // ---- Informe de canales (últimos 30 días) ----
    const since = new Date(now.getTime() - CHANNEL_WINDOW_DAYS * 24 * 3_600_000);
    const resRows = await this.prisma.reservation.findMany({
      where: { restaurantId, createdAt: { gte: since } },
      select: { channel: true, status: true },
    });

    const total = resRows.length;
    const byChannel = new Map<Channel, ChannelReportRow>();
    for (const row of resRows) {
      let entry = byChannel.get(row.channel);
      if (!entry) {
        entry = {
          channel: row.channel,
          total: 0,
          requested: 0,
          confirmed: 0,
          cancelled: 0,
          noShow: 0,
          completed: 0,
          sharePct: 0,
        };
        byChannel.set(row.channel, entry);
      }
      entry.total++;
      switch (row.status) {
        case ReservationStatus.REQUESTED:
          entry.requested++;
          break;
        case ReservationStatus.CONFIRMED:
          entry.confirmed++;
          break;
        case ReservationStatus.CANCELLED:
          entry.cancelled++;
          break;
        case ReservationStatus.NO_SHOW:
          entry.noShow++;
          break;
        case ReservationStatus.COMPLETED:
          entry.completed++;
          break;
      }
    }
    const channels: ChannelReportRow[] = [...byChannel.values()].map((c) => ({
      ...c,
      sharePct: total > 0 ? Math.round((c.total / total) * 100) : 0,
    }));
    channels.sort((a, b) => b.total - a.total);

    const conversations = await this.prisma.conversation.groupBy({
      by: ['channel'],
      where: { restaurantId, createdAt: { gte: since } },
      _count: { _all: true },
    });

    // ---- Métricas del día y próximas (también en la zona del restaurante) ----
    const todayStart = horizonStart;
    const tomorrowStart = localDateStartToUtc(
      addDaysToKey(todayKey, 1),
      timezone,
    );
    const in7 = localDateStartToUtc(addDaysToKey(todayKey, 8), timezone);
    const [todayRows, upcomingRows] = await Promise.all([
      this.prisma.reservation.findMany({
        where: {
          restaurantId,
          status: { in: ACTIVE },
          startsAt: { gte: todayStart, lt: tomorrowStart },
        },
        select: { partySize: true },
      }),
      this.prisma.reservation.findMany({
        where: {
          restaurantId,
          status: { in: ACTIVE },
          startsAt: { gte: tomorrowStart, lt: in7 },
        },
        select: { partySize: true },
      }),
    ]);

    const confirmed = resRows.filter(
      (r) => r.status === ReservationStatus.CONFIRMED,
    ).length;
    const completed = resRows.filter(
      (r) => r.status === ReservationStatus.COMPLETED,
    ).length;
    const noShow = resRows.filter(
      (r) => r.status === ReservationStatus.NO_SHOW,
    ).length;
    const cancelled = resRows.filter(
      (r) => r.status === ReservationStatus.CANCELLED,
    ).length;

    return {
      generatedAt: now.toISOString(),
      capacity,
      today: {
        count: todayRows.length,
        covers: todayRows.reduce((s, r) => s + r.partySize, 0),
      },
      upcoming: {
        count: upcomingRows.length,
        covers: upcomingRows.reduce((s, r) => s + r.partySize, 0),
      },
      occupancy,
      channels,
      conversationsByChannel: conversations.map((c) => ({
        channel: c.channel,
        count: c._count._all,
      })),
      rates: {
        confirmationRate:
          total > 0 ? Math.round((confirmed / total) * 100) : 0,
        cancellationRate:
          total > 0 ? Math.round((cancelled / total) * 100) : 0,
        noShowRate:
          completed + noShow > 0
            ? Math.round((noShow / (completed + noShow)) * 100)
            : 0,
      },
    };
  }
}

/** Fecha local del restaurante (YYYY-MM-DD) para un instante UTC. */
function localDayKey(instant: Date, timeZone: string): string {
  return toLocalMinute(instant, timeZone).slice(0, 10);
}

/**
 * Suma días a una clave YYYY-MM-DD.
 *
 * El cálculo se ancla en UTC a propósito: sumar días sobre una fecha local
 * atravesando un cambio de horario de verano puede repetir o saltarse un día,
 * y aquí solo se quiere avanzar el calendario.
 */
function addDaysToKey(dateKey: string, days: number): string {
  const anchor = new Date(`${dateKey}T00:00:00.000Z`);
  anchor.setUTCDate(anchor.getUTCDate() + days);
  return anchor.toISOString().slice(0, 10);
}

/** Etiqueta corta en español para una fecha de calendario. */
function labelForDayKey(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00.000Z`).toLocaleDateString('es-EC', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}
