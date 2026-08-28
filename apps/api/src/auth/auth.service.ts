import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionPrincipal } from './auth.types';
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

  async register(input: RegisterInput): Promise<SessionPrincipal> {
    const email = normalizeEmail(input.email);
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });

    try {
      const principal = await this.prisma.$transaction(async (transaction) => {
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
        return principal;
      });
      return principal;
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

  async login(email: string, password: string): Promise<SessionPrincipal> {
    const user = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
      include: {
        memberships: { orderBy: { createdAt: 'asc' }, take: 2 },
      },
    });
    if (!user?.isActive || user.memberships.length !== 1) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordMatches = await argon2.verify(user.passwordHash, password);
    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const membership = user.memberships[0];
    const principal = {
      userId: user.id,
      tenantId: membership.tenantId,
      role: membership.role,
    };
    await this.recordBestEffort({
      tenantId: principal.tenantId,
      actorUserId: principal.userId,
      action: 'AUTH_LOGIN',
      targetType: 'User',
      targetId: principal.userId,
    });
    return principal;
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
