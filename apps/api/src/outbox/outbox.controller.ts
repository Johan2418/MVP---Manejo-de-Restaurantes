import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { OutboxOperationsService } from './outbox-operations.service';

@Controller('tenants/:tenantId/outbox')
@UseGuards(SessionGuard, TenantRoleGuard)
export class OutboxController {
  constructor(private readonly outbox: OutboxOperationsService) {}

  @Post('dlq/:eventId/replay')
  @requireTenantRole(UserRole.ADMIN)
  replay(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('eventId') eventId: string,
  ) {
    return this.outbox.replayDlq({
      tenantId: principal.tenantId,
      eventId,
      actorUserId: principal.userId,
    });
  }
}
