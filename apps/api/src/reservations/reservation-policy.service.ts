import { BadRequestException, Injectable } from '@nestjs/common';
import {
  dayOfWeekInTimeZone,
  localDateTimeToUtc,
  minuteOfDayInTimeZone,
  toLocalMinute,
} from '../common/dates';
import type {
  AlternativeRequest,
  AvailableSlot,
  RestaurantPolicy,
} from './reservation.types';

export type ReservationPolicyConfiguration = RestaurantPolicy & {
  reminderHoursBefore: number;
};

const CONFIGURATION_BOUNDS = {
  defaultDurationMinutes: { min: 15, max: 720 },
  minimumLeadMinutes: { min: 0, max: 10_080 },
  maxPartySize: { min: 1, max: 50 },
  reminderHoursBefore: { min: 0, max: 168 },
} as const;

@Injectable()
export class ReservationPolicyService {
  validateConfiguration(configuration: ReservationPolicyConfiguration): void {
    try {
      new Intl.DateTimeFormat('en-US', {
        timeZone: configuration.timezone,
      }).format();
    } catch {
      throw new BadRequestException('Restaurant timezone is invalid');
    }

    for (const [field, bounds] of Object.entries(CONFIGURATION_BOUNDS)) {
      const value = configuration[field as keyof typeof CONFIGURATION_BOUNDS];
      if (
        !Number.isInteger(value) ||
        value < bounds.min ||
        value > bounds.max
      ) {
        throw new BadRequestException(
          `${field} must be an integer between ${bounds.min} and ${bounds.max}`,
        );
      }
    }

    const enabledByWeekday = new Map<
      number,
      Array<{ open: number; close: number }>
    >();
    for (const opening of configuration.openingHours) {
      if (
        !Number.isInteger(opening.dayOfWeek) ||
        opening.dayOfWeek < 0 ||
        opening.dayOfWeek > 6
      ) {
        throw new BadRequestException('Opening-hour dayOfWeek is invalid');
      }
      const open = parseClockMinute(opening.openTime);
      const close = parseClockMinute(opening.closeTime);
      if (open >= close) {
        throw new BadRequestException(
          'Opening-hour closeTime must be after openTime',
        );
      }
      if (!opening.enabled) continue;
      const intervals = enabledByWeekday.get(opening.dayOfWeek) ?? [];
      if (
        intervals.some(
          (interval) => open < interval.close && close > interval.open,
        )
      ) {
        throw new BadRequestException(
          'Enabled opening-hour intervals cannot overlap',
        );
      }
      intervals.push({ open, close });
      enabledByWeekday.set(opening.dayOfWeek, intervals);
    }
  }

  toUtc(startsAtLocal: string, timezone: string): Date {
    return localDateTimeToUtc(startsAtLocal, timezone);
  }

  validate(input: {
    restaurant: RestaurantPolicy;
    startsAt: Date;
    partySize: number;
    durationMinutes?: number;
    now?: Date;
  }): void {
    const now = input.now ?? new Date();
    const { restaurant, startsAt, partySize } = input;
    const durationMinutes =
      input.durationMinutes ?? restaurant.defaultDurationMinutes;
    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('Reservation start time is invalid');
    }
    this.assertPartySize(restaurant, partySize);
    this.assertDurationMinutes(durationMinutes);
    if (startsAt.getTime() <= now.getTime()) {
      throw new BadRequestException('Reservation start time is in the past');
    }
    if (
      startsAt.getTime() <
      now.getTime() + restaurant.minimumLeadMinutes * 60_000
    ) {
      throw new BadRequestException('Reservation does not meet the lead time');
    }
    if (!this.isWithinOpeningHours(restaurant, startsAt, durationMinutes)) {
      throw new BadRequestException('Reservation is outside opening hours');
    }
  }

  alternatives(input: AlternativeRequest): AvailableSlot[] {
    const durationMinutes =
      input.durationMinutes ?? input.restaurant.defaultDurationMinutes;
    const intervalMinutes = input.slotIntervalMinutes ?? 30;
    const limit = input.limit ?? 3;
    this.assertDurationMinutes(durationMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes <= 0) {
      throw new BadRequestException(
        'Alternative interval must be a positive integer',
      );
    }
    if (!Number.isInteger(limit) || limit < 0) {
      throw new BadRequestException(
        'Alternative limit must be a non-negative integer',
      );
    }
    this.validateAlternativeRequest(input);
    if (limit === 0) return [];

    const candidates = this.openingStartsOnRequestedDay(
      input,
      durationMinutes,
      intervalMinutes,
    );
    const tables = input.tables
      .filter((table) => table.isActive && table.capacity >= input.partySize)
      .sort(
        (left, right) =>
          left.capacity - right.capacity || left.id.localeCompare(right.id),
      );
    const result: AvailableSlot[] = [];

    for (const startsAt of candidates) {
      if (startsAt.getTime() < input.requestedStartsAt.getTime()) continue;
      if (!this.isTemporallyEligible(input, startsAt, durationMinutes)) {
        continue;
      }
      const endsAt = startsAt.getTime() + durationMinutes * 60_000;
      for (const table of tables) {
        const clashes = input.occupied.some(
          (occupied) =>
            occupied.tableId === table.id &&
            occupied.startsAt.getTime() < endsAt &&
            occupied.startsAt.getTime() + occupied.durationMinutes * 60_000 >
              startsAt.getTime(),
        );
        if (!clashes) {
          result.push({
            startsAt,
            startsAtLocal: toLocalMinute(startsAt, input.restaurant.timezone),
            tableId: table.id,
            capacity: table.capacity,
          });
          if (result.length === limit) return result;
        }
      }
    }
    return result;
  }

  private validateAlternativeRequest(input: AlternativeRequest): void {
    if (Number.isNaN(input.requestedStartsAt.getTime())) {
      throw new BadRequestException('Reservation start time is invalid');
    }
    this.assertPartySize(input.restaurant, input.partySize);
  }

  private assertPartySize(
    restaurant: RestaurantPolicy,
    partySize: number,
  ): void {
    if (!Number.isInteger(partySize) || partySize < 1) {
      throw new BadRequestException('Party size must be a positive integer');
    }
    if (partySize > restaurant.maxPartySize) {
      throw new BadRequestException(
        'Reservation exceeds the maximum party size',
      );
    }
  }

  private assertDurationMinutes(durationMinutes: number): void {
    if (
      !Number.isInteger(durationMinutes) ||
      durationMinutes < CONFIGURATION_BOUNDS.defaultDurationMinutes.min ||
      durationMinutes > CONFIGURATION_BOUNDS.defaultDurationMinutes.max
    ) {
      throw new BadRequestException(
        `Reservation duration must be an integer between ${CONFIGURATION_BOUNDS.defaultDurationMinutes.min} and ${CONFIGURATION_BOUNDS.defaultDurationMinutes.max}`,
      );
    }
  }

  private isTemporallyEligible(
    input: AlternativeRequest,
    startsAt: Date,
    durationMinutes: number,
  ): boolean {
    const now = input.now ?? new Date();
    return (
      startsAt.getTime() > now.getTime() &&
      startsAt.getTime() >=
        now.getTime() + input.restaurant.minimumLeadMinutes * 60_000 &&
      this.isWithinOpeningHours(input.restaurant, startsAt, durationMinutes)
    );
  }

  private openingStartsOnRequestedDay(
    input: AlternativeRequest,
    durationMinutes: number,
    intervalMinutes: number,
  ): Date[] {
    const timezone = input.restaurant.timezone;
    const requestedLocal = toLocalMinute(input.requestedStartsAt, timezone);
    const date = requestedLocal.slice(0, 10);
    const dayOfWeek = dayOfWeekInTimeZone(input.requestedStartsAt, timezone);
    const starts: Date[] = [];

    for (const opening of input.restaurant.openingHours) {
      if (!opening.enabled || opening.dayOfWeek !== dayOfWeek) continue;
      const open = localDateTimeToUtc(`${date}T${opening.openTime}`, timezone);
      const close = localDateTimeToUtc(
        `${date}T${opening.closeTime}`,
        timezone,
      );
      for (
        let cursor = open.getTime();
        cursor + durationMinutes * 60_000 <= close.getTime();
        cursor += intervalMinutes * 60_000
      ) {
        starts.push(new Date(cursor));
      }
    }
    return [...new Set(starts.map((start) => start.getTime()))]
      .sort((left, right) => left - right)
      .map((start) => new Date(start));
  }

  private isWithinOpeningHours(
    restaurant: RestaurantPolicy,
    startsAt: Date,
    durationMinutes: number,
  ): boolean {
    const weekday = dayOfWeekInTimeZone(startsAt, restaurant.timezone);
    const startsAtMinute = minuteOfDayInTimeZone(startsAt, restaurant.timezone);
    const endsAtMinute = startsAtMinute + durationMinutes;
    return restaurant.openingHours.some((opening) => {
      if (!opening.enabled || opening.dayOfWeek !== weekday) return false;
      const openMinute = parseClockMinute(opening.openTime);
      const closeMinute = parseClockMinute(opening.closeTime);
      return startsAtMinute >= openMinute && endsAtMinute <= closeMinute;
    });
  }
}

function parseClockMinute(clock: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) {
    throw new BadRequestException(`Opening-hour time "${clock}" is invalid`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new BadRequestException(`Opening-hour time "${clock}" is invalid`);
  }
  return hours * 60 + minutes;
}
