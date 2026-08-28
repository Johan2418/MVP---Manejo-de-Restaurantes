import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Redirect,
  UseGuards,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntegrationProvider } from '@prisma/client';
import type { SessionPrincipal } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { requireTenantRole } from '../auth/require-tenant-role.decorator';
import { SessionGuard } from '../auth/session.guard';
import { TenantRoleGuard } from '../auth/tenant-role.guard';
import { UserRole } from '../prisma/prisma-types';
import { IntegrationsService } from './integrations.service';
import { GoogleCalendarEnabledGuard } from './google-calendar-enabled.guard';

/** Endpoints de integraciones, aislados por tenant/restaurante. */
@Controller('tenants/:tenantId/restaurants/:restaurantId/integrations')
@UseGuards(SessionGuard, TenantRoleGuard)
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  /** GET .../integrations — integraciones del restaurante (sin credenciales). */
  @Get()
  @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
  list(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.integrations.list(
      principal.tenantId,
      restaurantId,
      principal.userId,
    );
  }

  /** POST .../integrations/google/connect — URL de autorización de Google. */
  @Post('google/connect')
  @requireTenantRole(UserRole.ADMIN)
  connect(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    return this.integrations.getGoogleAuthUrl(
      principal.tenantId,
      restaurantId,
      principal.userId,
    );
  }

  /** POST .../integrations/google/disconnect — elimina la integración. */
  @Post('google/disconnect')
  @requireTenantRole(UserRole.ADMIN)
  async disconnectGoogle(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
  ) {
    await this.integrations.disconnect(
      principal.tenantId,
      restaurantId,
      IntegrationProvider.GOOGLE_CALENDAR,
    );
    return { ok: true };
  }

  /** POST .../integrations/:integrationId/sync — sincronización manual. */
  @Post(':integrationId/sync')
  @requireTenantRole(UserRole.ADMIN)
  sync(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Param('restaurantId') restaurantId: string,
    @Param('integrationId') integrationId: string,
  ) {
    return this.integrations.syncNow(
      principal.tenantId,
      restaurantId,
      integrationId,
      principal.userId,
    );
  }
}

/** Callback OAuth de Google (URL registrada en Google Cloud Console). */
@Controller('integrations/google')
@UseGuards(GoogleCalendarEnabledGuard, SessionGuard, TenantRoleGuard)
export class GoogleOAuthCallbackController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly config: ConfigService,
  ) {}

  /** GET /api/integrations/google/callback?code=...&state=... */
  @Get('callback')
  @Redirect()
  @requireTenantRole(UserRole.ADMIN)
  async callback(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    if (!this.googleCalendarEnabled) {
      throw new ServiceUnavailableException('Google Calendar is disabled');
    }
    if (error) {
      const fallback = 'http://localhost:3000';
      return {
        url: `${fallback}?error=google_oauth_${error}`,
        statusCode: 302,
      };
    }
    const { redirectUrl } = await this.integrations.handleGoogleCallback(
      code,
      state,
      principal,
    );
    return { url: redirectUrl, statusCode: 302 };
  }

  private get googleCalendarEnabled(): boolean {
    const value = this.config.get<string | boolean>('GOOGLE_CALENDAR_ENABLED');
    return value === true || value === 'true';
  }
}
