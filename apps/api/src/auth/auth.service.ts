import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuthenticatedIdentity,
  SessionPrincipal,
  TenantMembershipSummary,
} from './auth.types';
import { SessionService } from './session.service';

interface RegisterInput {
  email: string;
  password: string;
  tenantName: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
  ) {}

  async register(input: RegisterInput): Promise<AuthenticatedIdentity> {
    const email = normalizeEmail(input.email);
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });

    try {
      const identity = await this.prisma.$transaction(async (transaction) => {
        const tenant = await transaction.tenant.create({
          data: {
            name: input.tenantName.trim(),
            slug: createTenantSlug(input.tenantName),
          },
        });
        const user = await transaction.user.create({
          data: {
            email,
            passwordHash,
            memberships: {
              create: { tenantId: tenant.id, role: UserRole.ADMIN },
            },
          },
        });
        const principal = {
          userId: user.id,
          tenantId: tenant.id,
          role: UserRole.ADMIN,
        };
        await this.audit.record(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'AUTH_REGISTER',
            targetType: 'User',
            targetId: principal.userId,
          },
          transaction,
        );
        return {
          principal,
          memberships: [
            {
              tenantId: tenant.id,
              tenantName: tenant.name,
              role: UserRole.ADMIN,
            },
          ],
        };
      });
      return identity;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(email: string, password: string): Promise<AuthenticatedIdentity> {
    const user = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
      include: {
        memberships: {
          orderBy: { createdAt: 'asc' },
          include: { tenant: { select: { name: true } } },
        },
      },
    });
    // Un usuario sin ninguna membresia no tiene nada que ver: se rechaza igual
    // que una credencial invalida, sin revelar que la cuenta existe.
    if (!user?.isActive || user.memberships.length === 0) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordMatches = await argon2.verify(user.passwordHash, password);
    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const memberships = toMembershipSummaries(user.memberships);
    // La membresia mas antigua es el tenant activo por defecto; el cliente
    // puede cambiarlo despues con switchTenant().
    const principal = principalFor(user.id, memberships[0]);
    await this.recordBestEffort({
      tenantId: principal.tenantId,
      actorUserId: principal.userId,
      action: 'AUTH_LOGIN',
      targetType: 'User',
      targetId: principal.userId,
    });
    return { principal, memberships };
  }

  /** Identidad actual de una sesion ya autenticada (GET /auth/me). */
  async identityFor(
    principal: SessionPrincipal,
  ): Promise<AuthenticatedIdentity> {
    const memberships = await this.membershipsOf(principal.userId);
    // La sesion sobrevive en Redis a que se revoque la membresia en la base,
    // asi que se vuelve a comprobar en cada lectura en vez de confiar en ella.
    if (!memberships.some((m) => m.tenantId === principal.tenantId)) {
      throw new UnauthorizedException('Session is no longer valid');
    }
    return { principal, memberships };
  }

  /**
   * Cambia el tenant activo. Devuelve un principal nuevo; el llamador debe
   * emitir una sesion nueva, no reutilizar la anterior.
   */
  async switchTenant(
    principal: SessionPrincipal,
    tenantId: string,
  ): Promise<AuthenticatedIdentity> {
    const memberships = await this.membershipsOf(principal.userId);
    const target = memberships.find((m) => m.tenantId === tenantId);
    if (!target) {
      throw new ForbiddenException('User does not belong to that tenant');
    }
    const next = principalFor(principal.userId, target);
    await this.recordBestEffort({
      tenantId: next.tenantId,
      actorUserId: next.userId,
      action: 'AUTH_TENANT_SWITCH',
      targetType: 'Tenant',
      targetId: next.tenantId,
    });
    return { principal: next, memberships };
  }

  private async membershipsOf(
    userId: string,
  ): Promise<TenantMembershipSummary[]> {
    const memberships = await this.prisma.tenantMembership.findMany({
      where: { userId, user: { isActive: true } },
      orderBy: { createdAt: 'asc' },
      include: { tenant: { select: { name: true } } },
    });
    return toMembershipSummaries(memberships);
  }

  async logout(sessionId: string, principal?: SessionPrincipal): Promise<void> {
    await this.sessions.destroy(sessionId);
    if (principal) {
      await this.recordBestEffort({
        tenantId: principal.tenantId,
        actorUserId: principal.userId,
        action: 'AUTH_LOGOUT',
        targetType: 'User',
        targetId: principal.userId,
      });
    }
  }

  private async recordBestEffort(
    entry: Parameters<AuditService['record']>[0],
  ): Promise<void> {
    try {
      await this.audit.record(entry);
    } catch (error) {
      this.logger.error(
        `Audit write failed for ${entry.action}: ${(error as Error).message}`,
      );
    }
  }
}

function toMembershipSummaries(
  memberships: {
    tenantId: string;
    role: UserRole;
    tenant: { name: string };
  }[],
): TenantMembershipSummary[] {
  return memberships.map((membership) => ({
    tenantId: membership.tenantId,
    tenantName: membership.tenant.name,
    role: membership.role,
  }));
}

function principalFor(
  userId: string,
  membership: TenantMembershipSummary,
): SessionPrincipal {
  return {
    userId,
    tenantId: membership.tenantId,
    role: membership.role,
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function createTenantSlug(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${base || 'tenant'}-${randomBytes(4).toString('hex')}`;
}
