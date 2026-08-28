import { SetMetadata } from '@nestjs/common';
import { UserRole } from '../prisma/prisma-types';

export const TENANT_ROLES_KEY = 'tenantRoles';

export function requireTenantRole(...roles: UserRole[]): MethodDecorator {
  return SetMetadata(TENANT_ROLES_KEY, roles);
}
