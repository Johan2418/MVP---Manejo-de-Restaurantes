import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  Integration,
  IntegrationStatus,
  Prisma,
  ReservationStatus,
} from '@prisma/client';
import { addMinutes, toLocalDateTime } from '../../common/dates';
import { PrismaService } from '../../prisma/prisma.service';
import { ReservationsService } from '../../reservations/reservations.service';
import {
  CalendarCredentials,
  CalendarEvent,
  CalendarSyncContext,
} from './calendar.adapter';
import { CalendarAdapterFactory } from './calendar-adapter.factory';
import {
  CredentialVaultError,
  ProviderCredentialVaultService,
} from '../provider-credential-vault.service';

/** Ventana de sincronización: desde ahora hasta N días. */
const SYNC_HORIZON_DAYS = 45;

const GOOGLE_PROVIDER = 'GOOGLE_CALENDAR';
const RESERVATION_AGGREGATE = 'RESERVATION';
const SYNC_LEASE_MS = 5 * 60_000;
const PROVIDER_CALL_TIMEOUT_MS = 60_000;

interface OutboundMappingClaim {
  id: string;
  token: string;
  externalId: string | null;
  created: boolean;
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  deleted: number;
}

/**
 * Google Calendar is an outbound-only operational mirror during the pilot.
 * The reservation system stays authoritative: provider events are never read
 * to change reservations. External ids are persisted locally so upserts,
 * reschedules and cancellations remain idempotent.
 */
@Injectable()
export class CalendarSyncService {
  private readonly logger = new Logger(CalendarSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: CalendarAdapterFactory,
    private readonly reservations: ReservationsService,
    private readonly credentialVault: ProviderCredentialVaultService,
  ) {}

  /**
   * Sincroniza el restaurante con su calendario conectado (si existe).
   * Busca exclusivamente la integración Google Calendar habilitada para piloto.
   */
  async syncRestaurant(restaurantId: string): Promise<SyncResult> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        restaurantId,
        provider: GOOGLE_PROVIDER,
      },
    });
    if (!integration || integration.status !== IntegrationStatus.CONNECTED) {
      return { pushed: 0, pulled: 0, deleted: 0 };
    }

    try {
      const result = await this.performSync(integration);
      await this.prisma.integration.update({
        where: { id: integration.id },
        data: {
          status: IntegrationStatus.CONNECTED,
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });
      return result;
    } catch (err) {
      const unreadableCredentials = err instanceof CredentialVaultError;
      const message = unreadableCredentials
        ? 'Provider credentials cannot be decrypted. Reconnect the provider.'
        : (err as Error).message;
      this.logger.error(`Sync de ${restaurantId} falló: ${message}`);
      await this.prisma.integration
        .update({
          where: { id: integration.id },
          data: unreadableCredentials
            ? {
                status: IntegrationStatus.DISCONNECTED,
                credentials: Prisma.JsonNull,
                encryptedCredentials: null,
                credentialsKeyVersion: null,
                lastError: message,
              }
            : { status: IntegrationStatus.ERROR, lastError: message },
        })
        .catch(() => undefined);
      throw err;
    }
  }

  private async performSync(integration: Integration): Promise<SyncResult> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: integration.restaurantId },
    });
    if (!restaurant) return { pushed: 0, pulled: 0, deleted: 0 };

    const creds = this.credentialVault.open(
      {
        tenantId: integration.tenantId,
        restaurantId: integration.restaurantId,
        provider: integration.provider,
      },
      {
        encryptedCredentials:
          integration.encryptedCredentials ?? new Uint8Array(),
        credentialsKeyVersion: integration.credentialsKeyVersion ?? -1,
      },
    ) as CalendarCredentials;
    if (!hasValidCredentials(integration.provider, creds)) {
      throw new ServiceUnavailableException(
        'La integración no tiene credenciales válidas. Reconecta el calendario.',
      );
    }

    const adapter = this.adapters.get(integration.provider);

    // Renueva el token Google si está por expirar y persiste el refresco.
    const fresh = await adapter.refreshIfExpired(creds!);
    const ctx: CalendarSyncContext = {
      credentials: fresh,
      config: (integration.config as Record<string, unknown>) ?? {},
    };
    if (JSON.stringify(fresh) !== JSON.stringify(creds)) {
      const sealedCredentials = this.credentialVault.seal(
        {
          tenantId: integration.tenantId,
          restaurantId: integration.restaurantId,
          provider: integration.provider,
        },
        fresh as unknown as Record<string, unknown>,
      );
      await this.prisma.integration.update({
        where: { id: integration.id },
        data: {
          credentials: Prisma.JsonNull,
          encryptedCredentials: sealedCredentials.encryptedCredentials,
          credentialsKeyVersion: sealedCredentials.credentialsKeyVersion,
        },
      });
    }

    const now = new Date();
    const horizon = new Date(
      now.getTime() + SYNC_HORIZON_DAYS * 24 * 3_600_000,
    );

    const reservations = await this.prisma.reservation.findMany({
      where: {
        restaurantId: integration.restaurantId,
        startsAt: { gte: now, lt: horizon },
      },
      include: { guest: true },
    });

    let pushed = 0;
    let deleted = 0;

    // Outbound mirror: confirmed reservations are upserted and their provider
    // event ids are persisted locally. A cancellation removes only its own
    // mapped event; no provider event is interpreted as a reservation command.
    for (const r of reservations) {
      if (r.status === ReservationStatus.CONFIRMED && r.guestId) {
        const claim = await this.claimOutboundMapping(integration, r.id);
        if (!claim) continue;
        try {
          const event = this.buildEvent(
            r,
            restaurant.timezone,
            claim.externalId ?? undefined,
          );
          const synced = await this.upsertEventWithinLease(adapter, ctx, event);
          if (!synced.id) {
            throw new ServiceUnavailableException(
              'Google Calendar did not return an event id for the reservation.',
            );
          }
          await this.completeOutboundClaim(claim, synced.id);
          pushed++;
        } catch (error) {
          await this.releaseOutboundClaim(claim);
          throw error;
        }
        continue;
      }

      const externalRecord = await this.prisma.externalSyncRecord.findUnique({
        where: { provider_aggregateType_aggregateId: this.mappingKey(r.id) },
      });
      if (
        r.status === ReservationStatus.CANCELLED &&
        externalRecord?.externalId
      ) {
        await adapter.deleteEvent(ctx, externalRecord.externalId);
        await this.prisma.externalSyncRecord.delete({
          where: { id: externalRecord.id },
        });
        deleted++;
      }
    }

    return { pushed, pulled: 0, deleted };
  }

  private buildEvent(
    r: {
      id: string;
      startsAt: Date;
      durationMinutes: number;
      partySize: number;
      guest: { name: string; phone: string | null } | null;
      customerNotes: string | null;
    },
    timeZone: string,
    externalEventId?: string,
  ): CalendarEvent {
    const notes = [
      r.guest?.phone ? `Tel: ${r.guest.phone}` : null,
      r.customerNotes ? `Notas: ${r.customerNotes}` : null,
    ].filter(Boolean);
    return {
      id: externalEventId,
      summary: `Reserva: ${r.guest?.name ?? 'Comensal'} (${r.partySize})`,
      description: notes.length > 0 ? notes.join('\n') : undefined,
      start: {
        dateTime: toLocalDateTime(r.startsAt, timeZone),
        timeZone,
      },
      end: {
        dateTime: toLocalDateTime(
          addMinutes(r.startsAt, r.durationMinutes),
          timeZone,
        ),
        timeZone,
      },
      status: 'confirmed',
      reservationId: r.id,
    };
  }

  private mappingKey(reservationId: string) {
    return {
      provider: GOOGLE_PROVIDER,
      aggregateType: RESERVATION_AGGREGATE,
      aggregateId: reservationId,
    };
  }

  private async upsertEventWithinLease(
    adapter: ReturnType<CalendarAdapterFactory['get']>,
    ctx: CalendarSyncContext,
    event: CalendarEvent,
  ): Promise<CalendarEvent> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      PROVIDER_CALL_TIMEOUT_MS,
    );
    try {
      return await adapter.upsertEvent(ctx, event, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ServiceUnavailableException(
          'Google Calendar request timed out before the sync lease expired.',
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async claimOutboundMapping(
    integration: Integration,
    reservationId: string,
  ): Promise<OutboundMappingClaim | null> {
    const token = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SYNC_LEASE_MS);
    const key = this.mappingKey(reservationId);

    try {
      const created = await this.prisma.externalSyncRecord.create({
        data: {
          tenantId: integration.tenantId,
          ...key,
          externalId: '',
          version: 0,
          syncLeaseToken: token,
          syncLeaseExpiresAt: expiresAt,
        },
      });
      return { id: created.id, token, externalId: null, created: true };
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;
    }

    const existing = await this.prisma.externalSyncRecord.findUnique({
      where: { provider_aggregateType_aggregateId: key },
    });
    if (!existing || existing.tenantId !== integration.tenantId) return null;

    const claimed = await this.prisma.externalSyncRecord.updateMany({
      where: {
        id: existing.id,
        OR: [{ syncLeaseToken: null }, { syncLeaseExpiresAt: { lt: now } }],
      },
      data: { syncLeaseToken: token, syncLeaseExpiresAt: expiresAt },
    });
    if (claimed.count === 0) return null;

    return {
      id: existing.id,
      token,
      externalId: existing.externalId || null,
      created: false,
    };
  }

  private async completeOutboundClaim(
    claim: OutboundMappingClaim,
    externalId: string,
  ): Promise<void> {
    const completed = await this.prisma.externalSyncRecord.updateMany({
      where: { id: claim.id, syncLeaseToken: claim.token },
      data: {
        externalId,
        version: { increment: 1 },
        syncLeaseToken: null,
        syncLeaseExpiresAt: null,
      },
    });
    if (completed.count === 0) {
      throw new ServiceUnavailableException(
        'Outbound sync lease expired before the provider event was recorded.',
      );
    }
  }

  private async releaseOutboundClaim(
    claim: OutboundMappingClaim,
  ): Promise<void> {
    if (claim.created) {
      await this.prisma.externalSyncRecord.deleteMany({
        where: { id: claim.id, syncLeaseToken: claim.token },
      });
      return;
    }
    await this.prisma.externalSyncRecord.updateMany({
      where: { id: claim.id, syncLeaseToken: claim.token },
      data: { syncLeaseToken: null, syncLeaseExpiresAt: null },
    });
  }
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

/** Valida las credenciales mínimas según el proveedor. */
function hasValidCredentials(
  provider: string,
  creds: CalendarCredentials | null,
): creds is CalendarCredentials {
  if (!creds) return false;
  if (provider === 'GOOGLE_CALENDAR') return Boolean(creds.accessToken);
  return false;
}
