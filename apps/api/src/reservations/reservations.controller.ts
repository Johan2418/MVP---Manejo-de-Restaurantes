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
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import type { SessionPrincipal } from '../auth/auth.types';
import { UserRole } from '../prisma/prisma-types';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { TransitionReservationDto } from './dto/transition-reservation.dto';
import { UpdateReservationDto } from './dto/update-reservation.dto';
import { ReservationsService } from './reservations.service';

@Controller('tenants/:tenantId/restaurants/:restaurantId/reservations')
@UseGuards(SessionGuard, TenantRoleGuard)
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  /** GET .../reservations?date=YYYY-MM-DD */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Query('date') date: string,
  ) {
    return this.reservations.listByDate(principal.tenantId, restaurantId, date);
  }

  /** POST .../reservations */
  @Post()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  create(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Body() dto: CreateReservationDto,
  ) {
    return this.reservations.create(
      principal.tenantId,
      restaurantId,
      dto,
      principal.userId,
    );
  }

  /** GET .../reservations/:id */
  @Get(':id')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  get(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('id') id: string,
  ) {
    return this.reservations.get(principal.tenantId, restaurantId, id);
  }

  /** PATCH .../reservations/:id (reprogramar) */
  @Patch(':id')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  update(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateReservationDto,
  ) {
    return this.reservations.update(
      principal.tenantId,
      restaurantId,
      id,
      dto,
      principal.userId,
    );
  }

  /** POST .../reservations/:id/transition */
  @Post(':id/transition')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  transition(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('id') id: string,
    @Body() dto: TransitionReservationDto,
  ) {
    return this.reservations.transition(
      principal.tenantId,
      restaurantId,
      id,
      dto,
      principal.userId,
    );
  }
}
