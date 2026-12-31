import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { SessionPrincipal } from './auth.types';
import { SESSION_COOKIE_NAME, readCookie } from './session-cookie';
import { SessionService } from './session.service';

export type AuthenticatedRequest = Request & {
  principal?: SessionPrincipal;
};

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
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
