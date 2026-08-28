import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { ChannelsService } from './channels.service';
import { ReplyMessageDto } from './dto/reply-message.dto';

@Controller('tenants/:tenantId/restaurants/:restaurantId/conversations')
@UseGuards(SessionGuard, TenantRoleGuard)
export class ConversationsController {
  constructor(private readonly channels: ChannelsService) {}

  /** GET .../conversations — hilos con último mensaje y no-leídos. */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.channels.listConversations(principal.tenantId, restaurantId);
  }

  /** GET .../conversations/:conversationId/messages — hilo completo. */
  @Get(':conversationId/messages')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  messages(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('conversationId') conversationId: string,
  ) {
    return this.channels.listMessages(
      principal.tenantId,
      restaurantId,
      conversationId,
    );
  }

  /** POST .../conversations/:conversationId/read — marca como leído. */
  @Post(':conversationId/read')
  @HttpCode(200)
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  markRead(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('conversationId') conversationId: string,
  ) {
    return this.channels.markRead(
      principal.tenantId,
      restaurantId,
      conversationId,
    );
  }

  /** POST .../conversations/:conversationId/reply — respuesta saliente (SMS/WhatsApp). */
  @Post(':conversationId/reply')
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  reply(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('conversationId') conversationId: string,
    @Body() dto: ReplyMessageDto,
  ) {
    return this.channels.reply(
      principal.tenantId,
      restaurantId,
      conversationId,
      dto.body,
    );
  }
}
