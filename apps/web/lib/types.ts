import type {
  Channel,
  ConversationStatus,
  MessageDirection,
  MessageStatus,
  ReservationStatus,
} from "@reservas/shared";

export type TenantRole = "ADMIN" | "STAFF";

/** Perfil que expone GET /public/restaurants/:slug (sin ids internos). */
export interface PublicRestaurant {
  slug: string;
  name: string;
  timezone: string;
  defaultDurationMinutes: number;
  maxPartySize: number;
}

/** Franja pública: sin mesa, para no filtrar la distribución del salón. */
export interface PublicSlot {
  startsAt: string;
  durationMinutes: number;
}

export interface PublicAvailability {
  date: string;
  partySize: number;
  durationMinutes: number;
  slots: PublicSlot[];
}

export interface PublicReservation {
  reservationId: string;
  status: string;
}

export interface SessionPrincipal {
  userId: string;
  tenantId: string;
  role: TenantRole;
}

export interface TenantMembership {
  tenantId: string;
  tenantName: string;
  role: TenantRole;
}

/** Respuesta de /auth/login, /auth/register, /auth/me y /auth/tenant. */
export interface AuthIdentity {
  principal: SessionPrincipal;
  memberships: TenantMembership[];
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  _count?: { restaurants: number };
}

export interface Restaurant {
  id: string;
  name: string;
  timezone: string;
  /** Slug de la página pública; null significa "sin publicar". */
  bookingSlug?: string | null;
  defaultDurationMinutes: number;
  reminderHoursBefore: number;
  reminderChannel: Channel;
  _count?: { tables: number; reservations: number };
}

export interface ReservationOpeningHour {
  id?: string;
  dayOfWeek: number;
  openTime: string;
  closeTime: string;
  enabled: boolean;
}

export interface ReservationPolicy {
  timezone: string;
  defaultDurationMinutes: number;
  minimumLeadMinutes: number;
  maxPartySize: number;
  reminderHoursBefore: number;
  openingHours: ReservationOpeningHour[];
  canEdit: boolean;
}

export interface Table {
  id: string;
  name: string;
  capacity: number;
  zone: string | null;
  isActive: boolean;
}

export interface Guest {
  id: string;
  name: string;
  phone: string;
}

export interface Reservation {
  id: string;
  tableId: string | null;
  startsAt: string;
  durationMinutes: number;
  partySize: number;
  status: ReservationStatus;
  channel: Channel;
  customerNotes: string | null;
  reminderSentAt: string | null;
  guest: Guest | null;
  table: Table | null;
}

export interface Message {
  id: string;
  conversationId: string;
  direction: MessageDirection;
  body: string;
  mediaUrl: string | null;
  providerSid: string | null;
  status: MessageStatus;
  sentAt: string;
}

export interface Conversation {
  id: string;
  channel: Channel;
  guest: Guest | null;
  status: ConversationStatus;
  unread: number;
  lastMessageAt: string | null;
  lastMessage: Message | null;
}

export interface Integration {
  id: string;
  provider: "GOOGLE_CALENDAR" | "CALDAV" | "CRM_HUBSPOT";
  status: "CONNECTED" | "DISCONNECTED" | "ERROR";
  config: Record<string, unknown> | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuestSummary {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  notes: string | null;
  preferences: string | null;
  consent: boolean;
  visits: number;
  createdAt: string;
  updatedAt: string;
  _count: { reservations: number };
  reservations: Array<{
    startsAt: string;
    status: ReservationStatus;
  }>;
}

export interface GuestProfile extends Omit<GuestSummary, "_count" | "reservations"> {
  reservations: Array<{
    id: string;
    startsAt: string;
    durationMinutes: number;
    partySize: number;
    status: ReservationStatus;
    channel: Channel;
    customerNotes: string | null;
    table: Table | null;
  }>;
  conversations: Array<{
    id: string;
    channel: Channel;
    status: ConversationStatus;
    lastMessageAt: string | null;
    messages: Message[];
  }>;
}

export interface AnalyticsOverview {
  generatedAt: string;
  capacity: number;
  today: { count: number; covers: number };
  upcoming: { count: number; covers: number };
  occupancy: Array<{
    date: string;
    label: string;
    count: number;
    covers: number;
    occupancyPct: number;
  }>;
  channels: Array<{
    channel: Channel;
    total: number;
    requested: number;
    confirmed: number;
    cancelled: number;
    noShow: number;
    completed: number;
    sharePct: number;
  }>;
  conversationsByChannel: Array<{ channel: Channel; count: number }>;
  rates: {
    confirmationRate: number;
    cancellationRate: number;
    noShowRate: number;
  };
}
