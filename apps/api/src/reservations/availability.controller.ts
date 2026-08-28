import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { ReservationsService } from './reservations.service';

@Controller('tenants/:tenantId/restaurants/:restaurantId/availability')
@UseGuards(SessionGuard, TenantRoleGuard)
export class AvailabilityController {
  constructor(private readonly reservations: ReservationsService) {}

  /**
   * GET /api/tenants/:tenantId/restaurants/:restaurantId/availability
   *   ?date=YYYY-MM-DD&partySize=2&duration=90
   */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  availability(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Query('date') date: string,
    @Query('partySize', ParseIntPipe) partySize: number,
    @Query('duration', new ParseIntPipe({ optional: true })) duration?: number,
  ) {
    return this.reservations.getAvailability(
      principal.tenantId,
      restaurantId,
      date,
      partySize,
      duration,
    );
  }
}
