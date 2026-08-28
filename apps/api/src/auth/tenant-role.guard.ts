import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserRole } from '../prisma/prisma-types';
import { SessionPrincipal } from './auth.types';
import { TENANT_ROLES_KEY } from './require-tenant-role.decorator';

type TenantRequest = Request & {
  principal?: SessionPrincipal;
};

@Injectable()
export class TenantRoleGuard implements CanActivate {
  private readonly logger = new Logger(TenantRoleGuard.name);
  private readonly audit?: AuditService;

  constructor(
    private readonly reflector: Reflector,
    @Optional() prisma?: PrismaService,
  ) {
    this.audit = prisma ? new AuditService(prisma) : undefined;
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const request = context.switchToHttp().getRequest<TenantRequest>();
    const principal = request.principal;
    if (!principal) throw new UnauthorizedException();

    const routeTenantId = request.params?.tenantId;
    if (routeTenantId && routeTenantId !== principal.tenantId) {
      return this.deny(request, principal, ['MATCHING_TENANT']);
    }

    const roles = this.reflector.getAllAndOverride<UserRole[]>(
      TENANT_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (roles && !roles.includes(principal.role)) {
      return this.deny(request, principal, roles);
    }
    return true;
  }

  private deny(
    request: TenantRequest,
    principal: SessionPrincipal,
    requiredRoles: readonly string[],
  ): Promise<never> | never {
    const forbidden = new ForbiddenException();
    if (!this.audit) throw forbidden;

    return this.audit
      .record({
        tenantId: principal.tenantId,
        actorUserId: principal.userId,
        action: 'AUTH_ROLE_DENIED',
        targetType: 'Route',
        targetId: request.path || request.originalUrl || 'unknown',
        metadata: {
          method: request.method,
          path: request.path,
          requiredRoles,
        },
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Audit write failed for AUTH_ROLE_DENIED: ${(error as Error).message}`,
        );
      })
      .then(() => {
        throw forbidden;
      });
  }
}
