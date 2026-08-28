import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { SessionPrincipal } from './auth.types';
import { SessionService } from './session.service';

const SESSION_COOKIE_NAME = 'session';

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

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [cookieName, ...valueParts] = part.trim().split('=');
    if (cookieName === name) return valueParts.join('=') || null;
  }
  return null;
}
