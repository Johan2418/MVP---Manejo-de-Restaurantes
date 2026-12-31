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

/** Un tenant al que pertenece el usuario, para que el front pueda elegir. */
export interface TenantMembershipSummary {
  tenantId: string;
  tenantName: string;
  role: UserRole;
}

/**
 * Lo que ve el cliente tras autenticarse: el tenant activo de la sesion
 * (`principal`) mas todos los tenants disponibles para ese usuario.
 *
 * El `principal` sigue siendo de un solo tenant a proposito: `TenantRoleGuard`
 * compara `principal.tenantId` contra el `:tenantId` de la URL, y ese
 * invariante es lo que aisla a los tenants entre si. Cambiar de tenant emite
 * una sesion nueva en vez de ampliar el alcance de la existente.
 */
export interface AuthenticatedIdentity {
  principal: SessionPrincipal;
  memberships: TenantMembershipSummary[];
}
