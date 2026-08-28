import { ConflictException, UnauthorizedException } from '@nestjs/common';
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
    expect(registered.role).toBe(UserRole.ADMIN);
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
      expect(retried.role).toBe(UserRole.ADMIN);
      await expect(
        prisma.auditEvent.count({
          where: {
            tenantId: retried.tenantId,
            actorUserId: retried.userId,
            action: 'AUTH_REGISTER',
          },
        }),
      ).resolves.toBe(1);
    } finally {
      auditFailure.mockRestore();
    }
  });

  it('rejects login instead of selecting a tenant for multiple memberships', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.tenant.create({
      data: {
        name: `${tenantName} Secondary`,
        slug: `auth-secondary-${testId}`,
        memberships: {
          create: { userId: user.id, role: UserRole.STAFF },
        },
      },
    });
    const loginAuditsBefore = await prisma.auditEvent.count({
      where: { actorUserId: user.id, action: 'AUTH_LOGIN' },
    });

    await expect(service.login(email, password)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      prisma.auditEvent.count({
        where: { actorUserId: user.id, action: 'AUTH_LOGIN' },
      }),
    ).resolves.toBe(loginAuditsBefore);
  });
});
