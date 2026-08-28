export const REMINDER_RECONCILE_EVENT = 'reservation.reminder.reconcile';

/** Bound failures so one unavailable dependency cannot serially block an aggregate. */
export const REMINDER_OUTBOX_MAX_ATTEMPTS = 5;
export const REMINDER_OUTBOX_MAX_RETRY_DELAY_MS = 5 * 60_000;

export const REMINDER_OUTBOX_TERMINAL_STATUSES = [
  'PROCESSED',
  'SUPERSEDED',
  'DLQ',
] as const;
