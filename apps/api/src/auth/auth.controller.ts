import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import type { AuthenticatedIdentity, SessionPrincipal } from './auth.types';
import { CurrentPrincipal } from './current-principal.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { SwitchTenantDto } from './dto/switch-tenant.dto';
import {
  SESSION_COOKIE_NAME,
  assertTrustedOrigin,
  readCookie,
  sessionCookieOptions,
} from './session-cookie';
import { SessionGuard } from './session.guard';
import { SessionService } from './session.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly config: ConfigService,
  ) {}

  @Post('register')
  async register(
    @Req() request: Request,
    @Body() input: RegisterDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedIdentity> {
    assertTrustedOrigin(request, this.config);
    const identity = await this.auth.register(input);
    await this.issueSession(identity, response);
    return identity;
  }

  @Post('login')
  async login(
    @Req() request: Request,
    @Body() input: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedIdentity> {
    // Sin esto, otro sitio podria iniciar sesion a la victima en una cuenta ajena.
    assertTrustedOrigin(request, this.config);
    const identity = await this.auth.login(input.email, input.password);
    await this.issueSession(identity, response);
    return identity;
  }

  /**
   * Identidad de la sesion actual. El front lo usa al montar cada pagina
   * protegida: un 401 aqui significa "mandalo a /login".
   */
  @Get('me')
  @UseGuards(SessionGuard)
  me(
    @CurrentPrincipal() principal: SessionPrincipal,
  ): Promise<AuthenticatedIdentity> {
    return this.auth.identityFor(principal);
  }

  /**
   * Cambia el tenant activo de un usuario con varias membresias.
   * Emite una sesion nueva y revoca la anterior en vez de mutarla, para que un
   * identificador de sesion filtrado nunca gane alcance sobre otro tenant.
   */
  @Post('tenant')
  @UseGuards(SessionGuard)
  async switchTenant(
    @CurrentPrincipal() principal: SessionPrincipal,
    @Body() input: SwitchTenantDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedIdentity> {
    const identity = await this.auth.switchTenant(principal, input.tenantId);
    const previous = this.currentSessionId(request);
    await this.issueSession(identity, response);
    if (previous) {
      await this.sessions.destroy(previous);
    }
    return identity;
  }

  @Post('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ success: true }> {
    assertTrustedOrigin(request, this.config);
    const signedSessionId = readCookie(
      request.headers.cookie,
      SESSION_COOKIE_NAME,
    );
    if (signedSessionId) {
      const principal = await this.sessions.resolve(signedSessionId);
      if (principal) {
        await this.auth.logout(signedSessionId.split('.', 1)[0], principal);
      }
    }
    response.clearCookie(
      SESSION_COOKIE_NAME,
      sessionCookieOptions(this.config),
    );
    return { success: true };
  }

  private async issueSession(
    identity: AuthenticatedIdentity,
    response: Response,
  ): Promise<void> {
    const session = await this.sessions.create(identity.principal);
    response.cookie(
      SESSION_COOKIE_NAME,
      session.signedSessionId,
      sessionCookieOptions(this.config),
    );
  }

  private currentSessionId(request: Request): string | null {
    const signed = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    return signed ? signed.split('.', 1)[0] : null;
  }
}
