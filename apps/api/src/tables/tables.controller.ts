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
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import type { SessionPrincipal } from '../auth/auth.types';
import { UserRole } from '../prisma/prisma-types';
import { CreateTableDto } from './dto/create-table.dto';
import { UpdateTableDto } from './dto/update-table.dto';
import { TablesService } from './tables.service';

@Controller('tenants/:tenantId/restaurants/:restaurantId/tables')
@UseGuards(SessionGuard, TenantRoleGuard)
export class TablesController {
  constructor(private readonly tables: TablesService) {}

  /** GET /api/tenants/:tenantId/restaurants/:restaurantId/tables */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.tables.list(principal.tenantId, restaurantId);
  }

  /** POST /api/tenants/:tenantId/restaurants/:restaurantId/tables */
  @Post()
  @requireTenantRole(UserRole.ADMIN)
  create(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Body() dto: CreateTableDto,
  ) {
    return this.tables.create(principal.tenantId, restaurantId, dto);
  }

  /** PATCH /api/tenants/:tenantId/restaurants/:restaurantId/tables/:tableId */
  @Patch(':tableId')
  @requireTenantRole(UserRole.ADMIN)
  update(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('tableId') tableId: string,
    @Body() dto: UpdateTableDto,
  ) {
    return this.tables.update(principal.tenantId, restaurantId, tableId, dto);
  }

  /** DELETE .../tables/:tableId (baja lógica) */
  @Delete(':tableId')
  @requireTenantRole(UserRole.ADMIN)
  remove(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('tableId') tableId: string,
  ) {
    return this.tables.remove(principal.tenantId, restaurantId, tableId);
  }
}
