import { AuditService } from './audit.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('AuditService', () => {
  it('appends immutable rows while projecting only approved metadata', async () => {
    const createdRows: Array<Record<string, unknown>> = [];
    const prisma = {
      auditEvent: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          createdRows.push(structuredClone(data));
          return Promise.resolve(data);
        }),
      },
    } as unknown as PrismaService;
    const service = new AuditService(prisma);

    await service.record({
      tenantId: 'tenant-a',
      actorUserId: 'user-a',
      action: 'RESERVATION_UPDATED',
      targetType: 'Reservation',
      targetId: 'reservation-a',
      metadata: {
        changedFields: ['startsAt', 'partySize'],
        password: 'raw-password',
        sessionId: 'raw-session-id',
        accessToken: 'raw-oauth-token',
        providerSecret: 'raw-provider-secret',
      },
    });
    await service.record({
      tenantId: 'tenant-a',
      actorUserId: 'user-a',
      action: 'RESERVATION_TRANSITIONED',
      targetType: 'Reservation',
      targetId: 'reservation-a',
      metadata: { fromStatus: 'REQUESTED', toStatus: 'CONFIRMED' },
    });

    expect(createdRows).toHaveLength(2);
    expect(createdRows[0]).toEqual({
      tenantId: 'tenant-a',
      actorUserId: 'user-a',
      action: 'RESERVATION_UPDATED',
      targetType: 'Reservation',
      targetId: 'reservation-a',
      metadata: { changedFields: ['startsAt', 'partySize'] },
    });
    expect(createdRows[1]).toEqual({
      tenantId: 'tenant-a',
      actorUserId: 'user-a',
      action: 'RESERVATION_TRANSITIONED',
      targetType: 'Reservation',
      targetId: 'reservation-a',
      metadata: { fromStatus: 'REQUESTED', toStatus: 'CONFIRMED' },
    });
  });
});
