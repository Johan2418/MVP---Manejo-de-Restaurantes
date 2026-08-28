import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserRole } from '../prisma/prisma-types';
import { ReservationPolicyService } from '../reservations/reservation-policy.service';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { CreateTenantDto } from './dto/create-tenant.dto';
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

  async createTenant(dto: CreateTenantDto) {
    const slug = dto.slug ?? this.slugify(dto.name);
    return this.prisma.tenant.create({ data: { name: dto.name, slug } });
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

  createRestaurant(tenantId: string, dto: CreateRestaurantDto) {
    return this.prisma.restaurant.create({
      data: {
        tenantId,
        name: dto.name,
        timezone: dto.timezone,
        defaultDurationMinutes: dto.defaultDurationMinutes,
        reminderHoursBefore: dto.reminderHoursBefore,
        phone: dto.phone,
        twilioPhoneNumber: dto.twilioPhoneNumber,
      },
    });
  }

  async updateRestaurant(
    tenantId: string,
    restaurantId: string,
    dto: UpdateRestaurantDto,
  ) {
    await this.getRestaurant(tenantId, restaurantId);
    return this.prisma.restaurant.update({
      where: { id: restaurantId },
      data: dto,
    });
  }

  async removeRestaurant(tenantId: string, restaurantId: string) {
    await this.getRestaurant(tenantId, restaurantId);
    // Cascade elimina mesas, horarios y reservas asociadas.
    await this.prisma.restaurant.delete({ where: { id: restaurantId } });
    return { deleted: true };
  }

  private slugify(name: string): string {
    return (
      name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // quita tildes
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'tenant'
    );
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
