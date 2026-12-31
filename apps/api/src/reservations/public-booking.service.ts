import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import {
  canonicalPublicBookingRequestHash,
  IdempotencyKeyReusedError,
  IdempotencyService,
  type StoredPublicBookingResponse,
} from '../common/idempotency.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReservationApplicationService } from './reservation-application.service';
import type { ReservationResult } from './reservation.types';
import { ReservationsService } from './reservations.service';

export type PublicBookingInput = {
  name: string;
  phone: string;
  email?: string;
  startsAtLocal: string;
  partySize: number;
  durationMinutes?: number;
};

type PublicRestaurant = {
  id: string;
  tenantId: string;
  bookingSlug: string | null;
  name: string;
  timezone: string;
  defaultDurationMinutes: number;
  maxPartySize: number;
};

@Injectable()
export class PublicBookingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservations: ReservationsService,
    private readonly application: ReservationApplicationService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async getRestaurant(slug: string) {
    const restaurant = await this.restaurantBySlug(slug);
    return {
      slug: restaurant.bookingSlug,
      name: restaurant.name,
      timezone: restaurant.timezone,
      defaultDurationMinutes: restaurant.defaultDurationMinutes,
      maxPartySize: restaurant.maxPartySize,
    };
  }

  async getAvailability(
    slug: string,
    date: string,
    partySize: number,
    durationMinutes?: number,
  ) {
    const restaurant = await this.restaurantBySlug(slug);
    const availability = await this.reservations.getAvailability(
      restaurant.tenantId,
      restaurant.id,
      date,
      partySize,
      durationMinutes,
    );
    return {
      date: availability.date,
      partySize: availability.partySize,
      durationMinutes: availability.durationMinutes,
      slots: uniquePublicSlots(
        availability.slots,
        availability.durationMinutes,
      ),
    };
  }

  async create(
    slug: string,
    idempotencyKey: string,
    input: PublicBookingInput,
  ) {
    const restaurant = await this.restaurantBySlug(slug);
    try {
      const execution = await this.idempotency.execute({
        restaurantId: restaurant.id,
        scope: `public-booking:${restaurant.id}`,
        idempotencyKey,
        requestHash: canonicalPublicBookingRequestHash(input),
        execute: async (transaction) => {
          const result = await this.application.createInTransaction(
            transaction,
            {
              tenantId: restaurant.tenantId,
              restaurantId: restaurant.id,
              guest: {
                name: input.name,
                phone: input.phone,
                email: input.email,
              },
              startsAtLocal: input.startsAtLocal,
              partySize: input.partySize,
              durationMinutes: input.durationMinutes,
              channel: Channel.WEB,
            },
            {
              auditAction: 'PUBLIC_RESERVATION_CREATED',
              auditMetadata: { restaurantId: restaurant.id, source: 'public' },
            },
          );
          return publicResponse(
            result,
            input.durationMinutes ?? restaurant.defaultDurationMinutes,
          );
        },
      });
      return { status: execution.status, body: execution.body };
    } catch (error) {
      if (error instanceof IdempotencyKeyReusedError) {
        // El codigo permite a la pagina publica distinguirlo de otros 409.
        throw new ConflictException({
          statusCode: 409,
          error: 'IDEMPOTENCY_KEY_REUSED',
          message: 'Idempotency-Key already belongs to another request',
        });
      }
      throw error;
    }
  }

  private async restaurantBySlug(slug: string): Promise<PublicRestaurant> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { bookingSlug: slug },
      select: {
        id: true,
        tenantId: true,
        bookingSlug: true,
        name: true,
        timezone: true,
        defaultDurationMinutes: true,
        maxPartySize: true,
      },
    });
    if (!restaurant || !restaurant.bookingSlug) {
      throw new NotFoundException('Public restaurant not found');
    }
    return restaurant;
  }
}

function publicResponse(
  result: ReservationResult,
  durationMinutes: number,
): StoredPublicBookingResponse {
  if (result.kind === 'reserved') {
    return {
      status: 201,
      body: {
        reservationId: result.reservationId,
        status: 'REQUESTED',
      },
      reservationId: result.reservationId,
    };
  }
  return {
    status: 409,
    body: {
      error: 'NO_AVAILABILITY',
      alternatives: uniquePublicSlots(result.slots, durationMinutes),
    } satisfies Prisma.InputJsonObject,
  };
}

function uniquePublicSlots(
  slots: Array<{ startsAt: string | Date }>,
  durationMinutes: number,
) {
  const unique = new Map<
    string,
    { startsAt: string; durationMinutes: number }
  >();
  for (const slot of slots) {
    const startsAt =
      slot.startsAt instanceof Date
        ? slot.startsAt.toISOString()
        : slot.startsAt;
    const key = `${startsAt}:${durationMinutes}`;
    if (!unique.has(key)) {
      unique.set(key, { startsAt, durationMinutes });
    }
  }
  return [...unique.values()];
}
