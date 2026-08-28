import { BadRequestException } from '@nestjs/common';

/** Parsea "YYYY-MM-DD" a medianoche en hora local. Lanza 400 si el formato no es válido. */
export function parseLocalDate(dateStr: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new BadRequestException(
      `Fecha inválida: "${dateStr}" (formato esperado YYYY-MM-DD)`,
    );
  }
  const [, year, month, day] = match;
  return new Date(Number(year), Number(month) - 1, Number(day));
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

/** Clave "YYYY-MM-DD" en hora local de un Date. */
export function toDateKey(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

export function endOfDay(date: Date): Date {
  return addMinutes(date, 24 * 60);
}

/** "HH:MM" en hora local a partir de un Date. */
export function formatHHMM(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
}

/** Combina una fecha local con una hora "HH:MM". */
export function combineDateAndTime(date: Date, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hours,
    minutes,
  );
}

/**
 * Fecha/hora local "YYYY-MM-DDTHH:mm:ss" (sin offset) para una zona IANA.
 * Se usa al crear eventos en Google Calendar junto con el campo timeZone.
 */
export function toLocalDateTime(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  // Algunos motores devuelven "24" para medianoche en hora 12:00; normalizar.
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}`;
}

type LocalDateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const LOCAL_MINUTE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * Converts a strict offset-free local minute in an IANA zone to one UTC
 * instant. Missing and repeated wall-clock minutes are rejected deliberately:
 * callers must ask the guest for an unambiguous time instead of guessing.
 */
export function localDateTimeToUtc(local: string, timeZone: string): Date {
  const requested = parseLocalMinute(local);
  assertIanaTimeZone(timeZone);
  const matches = localMinuteCandidates(requested, timeZone);

  if (matches.length === 0) {
    throw new BadRequestException(
      `La hora local "${local}" does not exist in ${timeZone}`,
    );
  }
  if (matches.length > 1) {
    throw new BadRequestException(
      `La hora local "${local}" is ambiguous in ${timeZone}`,
    );
  }
  return matches[0];
}

/**
 * Returns the earliest representable instant on a local calendar date.
 *
 * This is intentionally distinct from `localDateTimeToUtc`: reservation
 * create/reschedule commands reject missing or ambiguous wall-clock minutes,
 * while a read range needs a deterministic boundary when a DST transition
 * skips midnight.
 */
export function localDateStartToUtc(date: string, timeZone: string): Date {
  const requested = parseLocalMinute(`${date}T00:00`);
  assertIanaTimeZone(timeZone);

  for (let minuteOfDay = 0; minuteOfDay < 24 * 60; minuteOfDay += 1) {
    const minute = {
      ...requested,
      hour: Math.floor(minuteOfDay / 60),
      minute: minuteOfDay % 60,
    };
    const matches = localMinuteCandidates(minute, timeZone).sort(
      (left, right) => left.getTime() - right.getTime(),
    );
    if (matches.length > 0) return matches[0];
  }

  throw new BadRequestException(
    `El día local "${date}" no existe en ${timeZone}`,
  );
}

/** Formats a UTC instant as a strict offset-free local minute in an IANA zone. */
export function toLocalMinute(date: Date, timeZone: string): string {
  const local = formatLocalParts(date, timeZone);
  return `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}T${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
}

/** Returns the local calendar day index (0 Sunday through 6 Saturday). */
export function dayOfWeekInTimeZone(date: Date, timeZone: string): number {
  const local = formatLocalParts(date, timeZone);
  return new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
}

/** Returns the hour/minute of an instant in the supplied IANA zone. */
export function minuteOfDayInTimeZone(date: Date, timeZone: string): number {
  const local = formatLocalParts(date, timeZone);
  return local.hour * 60 + local.minute;
}

function parseLocalMinute(local: string): LocalDateTimeParts {
  const match = LOCAL_MINUTE_PATTERN.exec(local);
  if (!match) {
    throw new BadRequestException(
      'La fecha/hora local debe usar el formato offset-free YYYY-MM-DDTHH:mm',
    );
  }
  const [, year, month, day, hour, minute] = match;
  const parsed = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
  };
  const normalized = new Date(
    Date.UTC(
      parsed.year,
      parsed.month - 1,
      parsed.day,
      parsed.hour,
      parsed.minute,
    ),
  );
  if (
    normalized.getUTCFullYear() !== parsed.year ||
    normalized.getUTCMonth() + 1 !== parsed.month ||
    normalized.getUTCDate() !== parsed.day ||
    normalized.getUTCHours() !== parsed.hour ||
    normalized.getUTCMinutes() !== parsed.minute
  ) {
    throw new BadRequestException(`La fecha/hora local "${local}" es inválida`);
  }
  return parsed;
}

function assertIanaTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format();
  } catch {
    throw new BadRequestException(`Zona horaria IANA inválida: "${timeZone}"`);
  }
}

function formatLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

function offsetAt(date: Date, timeZone: string): number {
  const local = formatLocalParts(date, timeZone);
  return (
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) -
    date.getTime()
  );
}

function localMinuteCandidates(
  requested: LocalDateTimeParts,
  timeZone: string,
): Date[] {
  const nominalUtc = Date.UTC(
    requested.year,
    requested.month - 1,
    requested.day,
    requested.hour,
    requested.minute,
  );
  const offsets = new Set(
    [-2, -1, 0, 1, 2].map((dayOffset) =>
      offsetAt(new Date(nominalUtc + dayOffset * 24 * 60 * 60_000), timeZone),
    ),
  );
  return [...offsets]
    .map((offset) => new Date(nominalUtc - offset))
    .filter((candidate) => sameLocalMinute(candidate, requested, timeZone));
}

function sameLocalMinute(
  date: Date,
  expected: LocalDateTimeParts,
  timeZone: string,
): boolean {
  const actual = formatLocalParts(date, timeZone);
  return (
    actual.year === expected.year &&
    actual.month === expected.month &&
    actual.day === expected.day &&
    actual.hour === expected.hour &&
    actual.minute === expected.minute
  );
}
