function partsToRecord(parts: Intl.DateTimeFormatPart[]) {
  return Object.fromEntries(
    parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]),
  );
}

export function reservationDateKey(instant: string | Date, timeZone: string): string {
  const parts = partsToRecord(
    new Intl.DateTimeFormat("es-EC", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(instant)),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function reservationTimeLabel(instant: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es-EC", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(instant));
}

export function restaurantTodayKey(timeZone: string): string {
  return reservationDateKey(new Date(), timeZone);
}

export function shiftDateKey(key: string, delta: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + delta));
  return shifted.toISOString().slice(0, 10);
}

export function weekDateKeys(key: string): string[] {
  const [year, month, day] = key.split("-").map(Number);
  const selected = new Date(Date.UTC(year, month - 1, day));
  const mondayOffset = (selected.getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) =>
    shiftDateKey(key, index - mondayOffset),
  );
}

export function localDayLabel(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("es-EC", {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}
