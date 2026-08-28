import type { Channel, ReservationStatus } from '@prisma/client';

export type ReservationCommand = {
  tenantId: string;
  restaurantId: string;
  guest: { name: string; phone: string; email?: string };
  startsAtLocal: string;
  partySize: number;
  durationMinutes?: number;
  channel: Channel;
  initialStatus?: ReservationStatus;
  idempotencyKey?: string;
};

export type ReservationDetailsUpdate = {
  tenantId: string;
  restaurantId: string;
  reservationId: string;
  startsAt?: Date;
  startsAtLocal?: string;
  durationMinutes?: number;
  partySize?: number;
  tableId?: string;
  customerNotes?: string;
  internalNotes?: string;
};

export type AvailableSlot = {
  startsAt: Date;
  startsAtLocal: string;
  tableId: string;
  capacity: number;
};

export type ReservationResult =
  | { kind: 'reserved'; reservationId: string; tableId: string }
  | { kind: 'alternatives'; slots: AvailableSlot[] };

export type OpeningHoursPolicy = {
  dayOfWeek: number;
  openTime: string;
  closeTime: string;
  enabled: boolean;
};

export type RestaurantPolicy = {
  timezone: string;
  defaultDurationMinutes: number;
  minimumLeadMinutes: number;
  maxPartySize: number;
  openingHours: OpeningHoursPolicy[];
};

export type ReservationTable = {
  id: string;
  capacity: number;
  isActive: boolean;
};

export type OccupiedTableSlot = {
  tableId: string;
  startsAt: Date;
  durationMinutes: number;
};

export type AlternativeRequest = {
  restaurant: RestaurantPolicy;
  requestedStartsAt: Date;
  partySize: number;
  tables: ReservationTable[];
  occupied: OccupiedTableSlot[];
  durationMinutes?: number;
  now?: Date;
  slotIntervalMinutes?: number;
  limit?: number;
};
