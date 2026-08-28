import { Controller, Get, UseGuards } from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { RestaurantsService } from './restaurants.service';

@Controller('tenants')
@UseGuards(SessionGuard, TenantRoleGuard)
export class TenantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  /** GET /api/tenants */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  async list(@CurrentPrincipal() principal: SessionPrincipal) {
    const tenants = await this.restaurants.listTenants();
    return tenants.filter((tenant) => tenant.id === principal.tenantId);
  }
}
