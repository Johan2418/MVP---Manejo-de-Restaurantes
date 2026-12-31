import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateReservationPolicyDto } from './dto/update-reservation-policy.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';
import { RestaurantsService } from './restaurants.service';

@Controller('tenants/:tenantId/restaurants')
@UseGuards(SessionGuard, TenantRoleGuard)
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  /** GET /api/tenants/:tenantId/restaurants */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(@CurrentPrincipal() principal: SessionPrincipal) {
    return this.restaurants.listRestaurants(principal.tenantId);
  }

  /** POST /api/tenants/:tenantId/restaurants */
  @Post()
  @requireTenantRole(UserRole.ADMIN)
  create(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Body() dto: CreateRestaurantDto,
  ) {
    return this.restaurants.createRestaurant(
      principal.tenantId,
      dto,
      principal.userId,
    );
  }

  /** GET /api/tenants/:tenantId/restaurants/:restaurantId/reservation-policy */
  @Get(':restaurantId/reservation-policy')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  getReservationPolicy(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.restaurants.getReservationPolicy(
      principal.tenantId,
      restaurantId,
      principal.role,
    );
  }

  /** PATCH /api/tenants/:tenantId/restaurants/:restaurantId/reservation-policy */
  @Patch(':restaurantId/reservation-policy')
  @requireTenantRole(UserRole.ADMIN)
  updateReservationPolicy(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Body() dto: UpdateReservationPolicyDto,
  ) {
    return this.restaurants.updateReservationPolicy(
      principal.tenantId,
      restaurantId,
      principal.userId,
      dto,
    );
  }

  /** GET /api/tenants/:tenantId/restaurants/:restaurantId */
  @Get(':restaurantId')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  get(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.restaurants.getRestaurant(principal.tenantId, restaurantId);
  }

  /** PATCH /api/tenants/:tenantId/restaurants/:restaurantId */
  @Patch(':restaurantId')
  @requireTenantRole(UserRole.ADMIN)
  update(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Body() dto: UpdateRestaurantDto,
  ) {
    return this.restaurants.updateRestaurant(
      principal.tenantId,
      restaurantId,
      dto,
      principal.userId,
    );
  }

  /** DELETE /api/tenants/:tenantId/restaurants/:restaurantId */
  @Delete(':restaurantId')
  @requireTenantRole(UserRole.ADMIN)
  remove(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.restaurants.removeRestaurant(principal.tenantId, restaurantId);
  }
}
