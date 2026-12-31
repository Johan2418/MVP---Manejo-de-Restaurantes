import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserRole } from '../prisma/prisma-types';
import { ReservationPolicyService } from '../reservations/reservation-policy.service';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateReservationPolicyDto } from './dto/update-reservation-policy.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';

@Injectable()
export class RestaurantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: ReservationPolicyService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Tenants ----------

  listTenants() {
    return this.prisma.tenant.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { restaurants: true } } },
    });
  }

  // ---------- Restaurantes (siempre dentro de un tenant) ----------

  async assertTenantExists(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} no encontrado`);
    }
    return tenant;
  }

  listRestaurants(tenantId: string) {
    return this.prisma.restaurant.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { tables: true, reservations: true } } },
    });
  }

  async getRestaurant(tenantId: string, restaurantId: string) {
    await this.assertTenantExists(tenantId);
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
    });
    if (!restaurant) {
      throw new NotFoundException(`Restaurante ${restaurantId} no encontrado`);
    }
    return restaurant;
  }

  async getReservationPolicy(
    tenantId: string,
    restaurantId: string,
    role: UserRole,
  ) {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, tenantId },
      include: {
        openingHours: {
          orderBy: [
            { dayOfWeek: 'asc' },
            { openTime: 'asc' },
            { closeTime: 'asc' },
          ],
        },
      },
    });
    if (!restaurant) {
      throw new NotFoundException(`Restaurante ${restaurantId} no encontrado`);
    }
    return this.policyResponse(restaurant, role === UserRole.ADMIN);
  }

  updateReservationPolicy(
    tenantId: string,
    restaurantId: string,
    actorUserId: string,
    dto: UpdateReservationPolicyDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "restaurants"
        WHERE "id" = ${restaurantId} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `);
      if (locked.length === 0) {
        throw new NotFoundException(
          `Restaurante ${restaurantId} no encontrado`,
        );
      }

      const current = await tx.restaurant.findUniqueOrThrow({
        where: { id: restaurantId },
        include: { openingHours: true },
      });
      const completePolicy = {
        timezone: dto.timezone ?? current.timezone,
        defaultDurationMinutes:
          dto.defaultDurationMinutes ?? current.defaultDurationMinutes,
        minimumLeadMinutes:
          dto.minimumLeadMinutes ?? current.minimumLeadMinutes,
        maxPartySize: dto.maxPartySize ?? current.maxPartySize,
        reminderHoursBefore:
          dto.reminderHoursBefore ?? current.reminderHoursBefore,
        openingHours: dto.openingHours ?? current.openingHours,
      };
      this.policy.validateConfiguration(completePolicy);

      await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
          timezone: completePolicy.timezone,
          defaultDurationMinutes: completePolicy.defaultDurationMinutes,
          minimumLeadMinutes: completePolicy.minimumLeadMinutes,
          maxPartySize: completePolicy.maxPartySize,
          reminderHoursBefore: completePolicy.reminderHoursBefore,
        },
      });
      if (dto.openingHours !== undefined) {
        await tx.openingHour.deleteMany({ where: { restaurantId } });
        if (dto.openingHours.length > 0) {
          await tx.openingHour.createMany({
            data: dto.openingHours.map((openingHour) => ({
              restaurantId,
              dayOfWeek: openingHour.dayOfWeek,
              openTime: openingHour.openTime,
              closeTime: openingHour.closeTime,
              enabled: openingHour.enabled,
            })),
          });
        }
      }

      const changedFields = Object.entries(dto)
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field)
        .sort();
      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'RESTAURANT_RESERVATION_POLICY_UPDATED',
          targetType: 'Restaurant',
          targetId: restaurantId,
          metadata: { changedFields, restaurantId },
        },
        tx,
      );

      const updated = await tx.restaurant.findUniqueOrThrow({
        where: { id: restaurantId },
        include: {
          openingHours: {
            orderBy: [
              { dayOfWeek: 'asc' },
              { openTime: 'asc' },
              { closeTime: 'asc' },
            ],
          },
        },
      });
      return this.policyResponse(updated, true);
    });
  }

  async createRestaurant(
    tenantId: string,
    dto: CreateRestaurantDto,
    actorUserId: string,
  ) {
    return this.translatingUniqueConflict(() =>
      this.prisma.$transaction(async (tx) => {
        const created = await tx.restaurant.create({
          data: {
            tenantId,
            name: dto.name,
            timezone: dto.timezone,
            defaultDurationMinutes: dto.defaultDurationMinutes,
            reminderHoursBefore: dto.reminderHoursBefore,
            phone: dto.phone,
            twilioPhoneNumber: dto.twilioPhoneNumber,
            bookingSlug: dto.bookingSlug ?? null,
          },
        });
        if (created.bookingSlug) {
          await this.recordPublication(tx, created, actorUserId);
        }
        return created;
      }),
    );
  }

  async updateRestaurant(
    tenantId: string,
    restaurantId: string,
    dto: UpdateRestaurantDto,
    actorUserId: string,
  ) {
    await this.getRestaurant(tenantId, restaurantId);

    return this.translatingUniqueConflict(() =>
      this.prisma.$transaction(async (tx) => {
        const updated = await tx.restaurant.update({
          where: { id: restaurantId },
          data: dto,
        });
        if ('bookingSlug' in dto) {
          await this.recordPublication(tx, updated, actorUserId);
        }
        return updated;
      }),
    );
  }

  /**
   * Publicar o despublicar la pagina publica cambia quien puede reservar sin
   * sesion. La traza va en la misma transaccion: el cambio no puede quedar
   * guardado sin su auditoria.
   */
  private recordPublication(
    tx: Prisma.TransactionClient,
    restaurant: { id: string; tenantId: string; bookingSlug: string | null },
    actorUserId: string,
  ) {
    return this.audit.record(
      {
        tenantId: restaurant.tenantId,
        actorUserId,
        action: restaurant.bookingSlug
          ? 'RESTAURANT_BOOKING_PAGE_PUBLISHED'
          : 'RESTAURANT_BOOKING_PAGE_UNPUBLISHED',
        targetType: 'Restaurant',
        targetId: restaurant.id,
        metadata: {
          changedFields: ['bookingSlug'],
          restaurantId: restaurant.id,
        },
      },
      tx,
    );
  }

  /**
   * Un nombre repetido en la organizacion, o un slug o numero ya usado por otro
   * restaurante, choca con un indice unico. Sin esta traduccion el usuario ve
   * un 500 en vez de saber que dato tiene que cambiar.
   */
  private async translatingUniqueConflict<T>(
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write();
    } catch (error) {
      const message = uniqueConflictMessage(error);
      if (message) throw new ConflictException(message);
      throw error;
    }
  }

  async removeRestaurant(tenantId: string, restaurantId: string) {
    await this.getRestaurant(tenantId, restaurantId);
    // Cascade elimina mesas, horarios y reservas asociadas.
    await this.prisma.restaurant.delete({ where: { id: restaurantId } });
    return { deleted: true };
  }

  private policyResponse(
    restaurant: {
      timezone: string;
      defaultDurationMinutes: number;
      minimumLeadMinutes: number;
      maxPartySize: number;
      reminderHoursBefore: number;
      openingHours: Array<{
        id: string;
        dayOfWeek: number;
        openTime: string;
        closeTime: string;
        enabled: boolean;
      }>;
    },
    canEdit: boolean,
  ) {
    return {
      timezone: restaurant.timezone,
      defaultDurationMinutes: restaurant.defaultDurationMinutes,
      minimumLeadMinutes: restaurant.minimumLeadMinutes,
      maxPartySize: restaurant.maxPartySize,
      reminderHoursBefore: restaurant.reminderHoursBefore,
      openingHours: restaurant.openingHours.map((openingHour) => ({
        id: openingHour.id,
        dayOfWeek: openingHour.dayOfWeek,
        openTime: openingHour.openTime,
        closeTime: openingHour.closeTime,
        enabled: openingHour.enabled,
      })),
      canEdit,
    };
  }
}

const UNIQUE_CONFLICT_MESSAGES: Record<string, string> = {
  bookingSlug: 'That booking slug is already taken',
  name: 'A restaurant with that name already exists',
  twilioPhoneNumber: 'That Twilio number is already assigned',
};

/** Mensaje para una violacion de indice unico (P2002 de Prisma) conocida. */
function uniqueConflictMessage(error: unknown): string | undefined {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return undefined;
  }
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  const fields: unknown[] = Array.isArray(target) ? target : [target];
  const field = Object.keys(UNIQUE_CONFLICT_MESSAGES).find((name) =>
    fields.includes(name),
  );
  return field && UNIQUE_CONFLICT_MESSAGES[field];
}
