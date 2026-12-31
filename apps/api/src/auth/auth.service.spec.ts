import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { UserRole } from '../prisma/prisma-types';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';

describe('AuthService', () => {
  const testId = `${process.pid}-${Date.now()}`;
  const email = `auth-unit-${testId}@example.com`;
  const atomicEmail = `auth-atomic-${testId}@example.com`;
  const tenantName = `Auth Unit ${testId}`;
  const password = 'S3gura!para-pruebas';
  let prisma: PrismaService;
  let audit: AuditService;
  let service: AuthService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    audit = new AuditService(prisma);
    service = new AuthService(prisma, audit, {
      destroy: jest.fn().mockResolvedValue(undefined),
    } as unknown as SessionService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { in: [email, atomicEmail] } },
      select: { id: true },
    });
    const userIds = users.map(({ id }) => id);
    if (userIds.length > 0) {
      await prisma.tenant.deleteMany({
        where: { memberships: { some: { userId: { in: userIds } } } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it('stores an Argon2id hash and verifies it during login', async () => {
    const registered = await service.register({ email, password, tenantName });

    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(service.login(email, password)).resolves.toEqual(registered);
    await expect(
      service.login(email, 'incorrect-password'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(registered.principal.role).toBe(UserRole.ADMIN);
    expect(registered.memberships).toEqual([
      {
        tenantId: registered.principal.tenantId,
        tenantName,
        role: UserRole.ADMIN,
      },
    ]);
  });

  it('rejects a duplicate email without creating another tenant', async () => {
    const tenantCount = await prisma.tenant.count();

    await expect(
      service.register({
        email: email.toUpperCase(),
        password: 'Otra!clave-segura',
        tenantName: `${tenantName} Duplicate`,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(prisma.tenant.count()).resolves.toBe(tenantCount);
  });

  it('rolls back identity and membership state when registration audit fails', async () => {
    const atomicTenantName = `${tenantName} Atomic`;
    const auditFailure = jest
      .spyOn(audit, 'record')
      .mockRejectedValueOnce(new Error('audit write failed'));

    try {
      await expect(
        service.register({
          email: atomicEmail,
          password,
          tenantName: atomicTenantName,
        }),
      ).rejects.toThrow('audit write failed');
      await expect(
        prisma.user.findUnique({ where: { email: atomicEmail } }),
      ).resolves.toBeNull();
      await expect(
        prisma.tenant.count({ where: { name: atomicTenantName } }),
      ).resolves.toBe(0);
      await expect(
        prisma.tenantMembership.count({
          where: { user: { email: atomicEmail } },
        }),
      ).resolves.toBe(0);

      const retried = await service.register({
        email: atomicEmail,
        password,
        tenantName: atomicTenantName,
      });
      expect(retried.principal.role).toBe(UserRole.ADMIN);
      await expect(
        prisma.auditEvent.count({
          where: {
            tenantId: retried.principal.tenantId,
            actorUserId: retried.principal.userId,
            action: 'AUTH_REGISTER',
          },
        }),
      ).resolves.toBe(1);
    } finally {
      auditFailure.mockRestore();
    }
  });

  it('logs in a multi-tenant user with the oldest membership active', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const secondaryName = `${tenantName} Secondary`;
    const secondary = await prisma.tenant.create({
      data: {
        name: secondaryName,
        slug: `auth-secondary-${testId}`,
        memberships: {
          create: { userId: user.id, role: UserRole.STAFF },
        },
      },
    });

    const identity = await service.login(email, password);

    // El tenant activo es el de la membresia mas antigua, no el mas reciente.
    expect(identity.principal.role).toBe(UserRole.ADMIN);
    expect(identity.principal.tenantId).not.toBe(secondary.id);
    expect(identity.memberships).toHaveLength(2);
    expect(identity.memberships[1]).toEqual({
      tenantId: secondary.id,
      tenantName: secondaryName,
      role: UserRole.STAFF,
    });
  });

  it('switches the active tenant only to a tenant the user belongs to', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const secondary = await prisma.tenant.findUniqueOrThrow({
      where: { slug: `auth-secondary-${testId}` },
    });
    const { principal } = await service.login(email, password);

    const switched = await service.switchTenant(principal, secondary.id);
    expect(switched.principal).toEqual({
      userId: user.id,
      tenantId: secondary.id,
      role: UserRole.STAFF,
    });

    const foreign = await prisma.tenant.create({
      data: { name: `Foreign ${testId}`, slug: `auth-foreign-${testId}` },
    });
    await expect(
      service.switchTenant(principal, foreign.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.tenant.delete({ where: { id: foreign.id } });
  });

  it('rejects an identity lookup once the membership is gone', async () => {
    const { principal } = await service.login(email, password);
    const membership = await prisma.tenantMembership.findFirstOrThrow({
      where: { userId: principal.userId, tenantId: principal.tenantId },
    });

    await prisma.tenantMembership.delete({ where: { id: membership.id } });
    try {
      await expect(service.identityFor(principal)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    } finally {
      await prisma.tenantMembership.create({
        data: {
          id: membership.id,
          userId: membership.userId,
          tenantId: membership.tenantId,
          role: membership.role,
          createdAt: membership.createdAt,
        },
      });
    }
  });
});
