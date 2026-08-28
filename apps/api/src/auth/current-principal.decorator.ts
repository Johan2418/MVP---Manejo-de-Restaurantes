import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { SessionPrincipal } from './auth.types';
import { AuthenticatedRequest } from './session.guard';

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): SessionPrincipal => {
    const principal = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().principal;
    if (!principal) {
      throw new Error('Session principal was not attached to the request');
    }
    return principal;
  },
);
