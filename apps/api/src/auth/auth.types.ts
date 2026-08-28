import { UserRole } from '../prisma/prisma-types';

export interface SessionPrincipal {
  userId: string;
  tenantId: string;
  role: UserRole;
}

export interface AuthenticatedSession {
  principal: SessionPrincipal;
  sessionId: string;
  signedSessionId: string;
}
