/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- transaction double mirrors Prisma's generic callback. */
import { NotFoundException } from '@nestjs/common';
import { OutboxOperationsService } from './outbox-operations.service';

describe('OutboxOperationsService', () => {
  const event = {
    id: 'outbox-row',
    eventId: 'event-1',
    tenantId: 'tenant-1',
    status: 'DLQ',
    attempts: 5,
  };

  function fixture() {
    const transaction = {
      outboxEvent: {
        findFirst: jest.fn().mockResolvedValue(event),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ ...event, status: 'QUEUED' }),
        count: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback) => callback(transaction)),
      outboxEvent: {
        count: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    return {
      service: new OutboxOperationsService(prisma as never, audit as never),
      prisma,
      transaction,
      audit,
    };
  }

  it('requeues exactly one tenant-owned DLQ event and writes an audit record', async () => {
    const { service, transaction, audit } = fixture();

    await expect(
      service.replayDlq({
        tenantId: 'tenant-1',
        eventId: 'event-1',
        actorUserId: 'admin-1',
      }),
    ).resolves.toMatchObject({ id: 'outbox-row', status: 'QUEUED' });

    expect(transaction.outboxEvent.findFirst).toHaveBeenCalledWith({
      where: { eventId: 'event-1', tenantId: 'tenant-1', status: 'DLQ' },
    });
    expect(transaction.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'outbox-row', status: 'DLQ' },
        data: expect.objectContaining({
          status: 'QUEUED',
          attempts: 0,
          lastError: null,
        }),
      }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'outbox.dlq.replayed' }),
      transaction,
    );
  });

  it('does not replay an event outside the caller tenant or outside DLQ', async () => {
    const { service, transaction } = fixture();
    transaction.outboxEvent.findFirst.mockResolvedValue(null);

    await expect(
      service.replayDlq({
        tenantId: 'tenant-1',
        eventId: 'another-tenant-event',
        actorUserId: 'admin-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(transaction.outboxEvent.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a concurrent second replay after the first claim changed the status', async () => {
    const { service, transaction, audit } = fixture();
    transaction.outboxEvent.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(
      service.replayDlq({
        tenantId: 'tenant-1',
        eventId: 'event-1',
        actorUserId: 'admin-1',
      }),
    ).resolves.toMatchObject({ status: 'QUEUED' });
    await expect(
      service.replayDlq({
        tenantId: 'tenant-1',
        eventId: 'event-1',
        actorUserId: 'admin-2',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });
});
