import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { CreateGuestDto } from './dto/create-guest.dto';
import { UpdateGuestDto } from './dto/update-guest.dto';
import { GuestsService } from './guests.service';

@Controller('tenants/:tenantId/guests')
@UseGuards(SessionGuard, TenantRoleGuard)
export class GuestsController {
  constructor(private readonly guests: GuestsService) {}

  /** GET /api/tenants/:tenantId/guests?q=... */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Query('q') q?: string,
  ) {
    return this.guests.list(principal.tenantId, q);
  }

  /** POST /api/tenants/:tenantId/guests */
  @Post()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  create(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Body() dto: CreateGuestDto,
  ) {
    return this.guests.create(principal.tenantId, dto);
  }

  /** PATCH /api/tenants/:tenantId/guests/:guestId */
  @Patch(':guestId')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  update(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('guestId') guestId: string,
    @Body() dto: UpdateGuestDto,
  ) {
    return this.guests.update(principal.tenantId, guestId, dto);
  }
}

/**
 * CRM propio (Fase 4): comensales con actividad en un restaurante concreto.
 * Escopeado por restaurante para el panel; los datos viven en `Guest`.
 */
@Controller('tenants/:tenantId/restaurants/:restaurantId/guests')
@UseGuards(SessionGuard, TenantRoleGuard)
export class RestaurantGuestsController {
  constructor(private readonly guests: GuestsService) {}

  /** GET /api/tenants/:tenantId/restaurants/:restaurantId/guests?q=... */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Query('q') q?: string,
  ) {
    return this.guests.listByRestaurant(principal.tenantId, restaurantId, q);
  }

  /** GET .../guests/:guestId — perfil completo (datos + historial). */
  @Get(':guestId')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  profile(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('guestId') guestId: string,
  ) {
    return this.guests.profile(principal.tenantId, restaurantId, guestId);
  }
}
