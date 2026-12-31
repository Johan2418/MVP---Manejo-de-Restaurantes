import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { AnalyticsService } from './analytics.service';

@Controller('tenants/:tenantId/restaurants/:restaurantId/analytics')
@UseGuards(SessionGuard, TenantRoleGuard)
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** GET .../analytics/overview?days=14 — ocupación + canales + tasas. */
  @Get('overview')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  overview(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Query('days') days?: string,
  ) {
    const horizonDays = days ? Number(days) : 14;
    if (!Number.isInteger(horizonDays)) {
      throw new BadRequestException('days must be an integer');
    }
    return this.analytics.overview(
      principal.tenantId,
      restaurantId,
      horizonDays,
    );
  }
}
