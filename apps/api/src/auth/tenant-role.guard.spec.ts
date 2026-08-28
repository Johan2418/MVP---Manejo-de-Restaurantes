import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../prisma/prisma-types';
import { SessionPrincipal } from './auth.types';
import { requireTenantRole } from './require-tenant-role.decorator';
import { SessionGuard } from './session.guard';
import { SessionService } from './session.service';
import { TenantRoleGuard } from './tenant-role.guard';

describe('tenant authorization guards', () => {
  const principal: SessionPrincipal = {
    userId: 'user-a',
    tenantId: 'tenant-a',
    role: UserRole.STAFF,
  };

  describe('SessionGuard', () => {
    it('rejects a request without a session cookie', async () => {
      const guard = new SessionGuard(sessionServiceResolving(principal));

      await expect(
        guard.canActivate(contextFor({ headers: {}, params: {} })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a tampered or expired session cookie', async () => {
      const guard = new SessionGuard(sessionServiceResolving(null));

      await expect(
        guard.canActivate(
          contextFor({
            headers: { cookie: 'session=tampered.value' },
            params: {},
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('attaches the resolved principal to the request', async () => {
      const request: TestRequest = {
        headers: { cookie: 'session=signed.value' },
        params: {},
      };
      const guard = new SessionGuard(sessionServiceResolving(principal));

      await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
      expect(request.principal).toEqual(principal);
    });
  });

  describe('TenantRoleGuard', () => {
    it('rejects a route tenant that differs from the session tenant', () => {
      const guard = new TenantRoleGuard(new Reflector());

      expect(() =>
        guard.canActivate(
          contextFor({
            headers: {},
            params: { tenantId: 'tenant-b' },
            principal,
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects STAFF from an ADMIN-only mutation', () => {
      class SettingsController {
        @requireTenantRole(UserRole.ADMIN)
        update(this: void): void {}
      }
      const guard = new TenantRoleGuard(new Reflector());

      expect(() =>
        guard.canActivate(
          contextFor(
            {
              headers: {},
              params: { tenantId: 'tenant-a' },
              principal,
            },
            SettingsController.prototype.update,
            SettingsController,
          ),
        ),
      ).toThrow(ForbiddenException);
    });

    it('allows a matching role within the session tenant', () => {
      class AgendaController {
        @requireTenantRole(UserRole.ADMIN, UserRole.STAFF)
        list(this: void): void {}
      }
      const guard = new TenantRoleGuard(new Reflector());

      expect(
        guard.canActivate(
          contextFor(
            {
              headers: {},
              params: { tenantId: 'tenant-a' },
              principal,
            },
            AgendaController.prototype.list,
            AgendaController,
          ),
        ),
      ).toBe(true);
    });
  });
});

interface TestRequest {
  headers: { cookie?: string };
  params: { tenantId?: string };
  principal?: SessionPrincipal;
}

function contextFor(
  request: TestRequest,
  handler: (...args: never[]) => unknown = () => undefined,
  controller: new (...args: never[]) => unknown = class {},
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

function sessionServiceResolving(
  resolved: SessionPrincipal | null,
): SessionService {
  return {
    resolve: () => Promise.resolve(resolved),
  } as unknown as SessionService;
}
