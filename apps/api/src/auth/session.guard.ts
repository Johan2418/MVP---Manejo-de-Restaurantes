import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { SessionPrincipal } from './auth.types';
import {
  SESSION_COOKIE_NAME,
  assertTrustedOrigin,
  readCookie,
} from './session-cookie';
import { SessionService } from './session.service';

export type AuthenticatedRequest = Request & {
  principal?: SessionPrincipal;
};

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    assertTrustedOrigin(request, this.config);
    const signedSessionId = readCookie(
      request.headers.cookie,
      SESSION_COOKIE_NAME,
    );
    if (!signedSessionId) throw new UnauthorizedException();

    const principal = await this.sessions.resolve(signedSessionId);
    if (!principal) throw new UnauthorizedException();

    request.principal = principal;
    return true;
  }
}
