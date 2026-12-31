/* eslint-disable @typescript-eslint/require-await -- the queue double preserves BullMQ's asynchronous contract. */
import { Channel, ReservationStatus } from '@prisma/client';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import { AuditService } from '../src/audit/audit.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  REMINDER_RECONCILE_EVENT,
  type ReminderOutboxReconcilerHooks,
  ReminderOutboxReconcilerService,
} from '../src/reminders/reminder-outbox-reconciler.service';
import { RemindersService } from '../src/reminders/reminders.service';
import { ReservationApplicationService } from '../src/reservations/reservation-application.service';
import { ReservationPolicyService } from '../src/reservations/reservation-policy.service';

type StoredJob = {
  name: string;
  data: { reservationId: string };
  options: { jobId: string; delay: number };
};

class RetryableQueue {
  readonly operations: string[] = [];
  failuresRemaining = 0;

  constructor(readonly jobs = new Map<string, StoredJob>()) {}

  async add(
    name: string,
    data: { reservationId: string },
    options: { jobId: string; delay: number },
  ): Promise<StoredJob> {
    this.operations.push(`add:${options.jobId}`);
    this.maybeFail();
    const existing = this.jobs.get(options.jobId);
    if (existing) return existing;
    const job = { name, data, options };
    this.jobs.set(options.jobId, job);
    return job;
  }

  async remove(jobId: string): Promise<number> {
    this.operations.push(`remove:${jobId}`);
    this.maybeFail();
    return this.jobs.delete(jobId) ? 1 : 0;
  }

  private maybeFail() {
    if (this.failuresRemaining === 0) return;
    this.failuresRemaining -= 1;
    throw new Error('Redis unavailable');
  }
}

describe('reminder reconcile outbox worker', () => {
  const prisma = new PrismaService();
  const tenantIds: string[] = [];

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    const ids = tenantIds.splice(0);
    await prisma.outboxEvent.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('confirming after reminder delivery preserves exactly one current no-show job', async () => {
    const setup = await createReservationFixture(prisma, {
      status: ReservationStatus.REQUESTED,
      reminderSentAt: new Date('2099-08-17T15:00:00.000Z'),
    });
    tenantIds.push(setup.tenantId);
    const queue = new RetryableQueue();
    queue.jobs.set(`reminder-${setup.reservationId}`, {
      name: 'send-reminder',
      data: { reservationId: setup.reservationId },
      options: { jobId: `reminder-${setup.reservationId}`, delay: 1 },
    });
    queue.jobs.set(`no-show-${setup.reservationId}`, {
      name: 'auto-no-show',
      data: { reservationId: setup.reservationId },
      options: { jobId: `no-show-${setup.reservationId}`, delay: 1 },
    });
    const application = new ReservationApplicationService(
      prisma,
      new ReservationPolicyService(),
      new AuditService(prisma),
    );
    const worker = makeWorker(prisma, queue);

    await application.confirm({
      tenantId: setup.tenantId,
      restaurantId: setup.restaurantId,
      reservationId: setup.reservationId,
    });
    await worker.processAvailable(10, new Date());

    expect(queue.jobs.size).toBe(1);
    expect(queue.jobs.has(`reminder-${setup.reservationId}`)).toBe(false);
    expect(queue.jobs.get(`no-show-${setup.reservationId}`)).toMatchObject({
      name: 'auto-no-show',
      data: { reservationId: setup.reservationId },
    });
    expect(
      await prisma.outboxEvent.findFirst({
        where: {
          aggregateId: setup.reservationId,
          eventType: REMINDER_RECONCILE_EVENT,
        },
        select: { status: true, attempts: true, version: true },
      }),
    ).toEqual({ status: 'PROCESSED', attempts: 1, version: 1 });
  });

  it('keeps Redis failures visible and retries the same aggregate version', async () => {
    const setup = await createReservationFixture(prisma);
    tenantIds.push(setup.tenantId);
    const eventId = await enqueueReminderEvent(prisma, setup, {
      version: 1,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
    });
    const queue = new RetryableQueue();
    queue.failuresRemaining = 1;
    const worker = makeWorker(prisma, queue);
    const firstAttemptAt = new Date('2099-08-17T12:01:00.000Z');

    await expect(worker.processAvailable(10, firstAttemptAt)).rejects.toThrow(
      'Redis unavailable',
    );
    const retry = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: {
        status: true,
        attempts: true,
        availableAt: true,
        lastError: true,
      },
    });
    expect(retry).toMatchObject({
      status: 'RETRY',
      attempts: 1,
      lastError: 'Redis unavailable',
    });
    expect(retry.availableAt.getTime()).toBeGreaterThan(
      firstAttemptAt.getTime(),
    );

    await worker.processAvailable(
      10,
      new Date(retry.availableAt.getTime() + 1),
    );

    expect(
      await prisma.outboxEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: { status: true, attempts: true, lastError: true },
      }),
    ).toEqual({ status: 'PROCESSED', attempts: 2, lastError: null });
    expect(queue.jobs.size).toBe(2);
  });

  it('moves an exhausted earlier version to DLQ and unblocks the next version', async () => {
    const setup = await createReservationFixture(prisma);
    tenantIds.push(setup.tenantId);
    const firstId = await enqueueReminderEvent(prisma, setup, {
      version: 1,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
    });
    const secondId = await enqueueReminderEvent(prisma, setup, {
      version: 2,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
    });
    const queue = new RetryableQueue();
    // Each attempt removes two jobs in parallel, so it consumes two failures.
    queue.failuresRemaining = 5 * 2;
    const worker = makeWorker(prisma, queue);
    let now = new Date('2099-08-17T12:00:00.000Z');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(worker.processAvailable(1, now)).rejects.toThrow(
        'Redis unavailable',
      );
      const first = await prisma.outboxEvent.findUniqueOrThrow({
        where: { id: firstId },
        select: { availableAt: true },
      });
      now = new Date(first.availableAt.getTime() + 1);
    }

    await expect(worker.processAvailable(10, now)).resolves.toBe(1);
    await expect(
      prisma.outboxEvent.findUniqueOrThrow({
        where: { id: firstId },
        select: { status: true, attempts: true, lastError: true },
      }),
    ).resolves.toEqual({
      status: 'DLQ',
      attempts: 5,
      lastError: 'Redis unavailable',
    });
    await expect(
      prisma.outboxEvent.findUniqueOrThrow({
        where: { id: secondId },
        select: { status: true, attempts: true },
      }),
    ).resolves.toEqual({ status: 'PROCESSED', attempts: 1 });
  });

  it('holds a newer version until the earlier version is available and reloads current state', async () => {
    const setup = await createReservationFixture(prisma, {
      startsAt: new Date('2099-08-17T20:00:00.000Z'),
    });
    tenantIds.push(setup.tenantId);
    const earlierAvailableAt = new Date('2099-08-17T13:00:00.000Z');
    await enqueueReminderEvent(prisma, setup, {
      version: 1,
      availableAt: earlierAvailableAt,
      payloadStartsAt: '2099-08-17T17:00:00.000Z',
    });
    await enqueueReminderEvent(prisma, setup, {
      version: 2,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
      payloadStartsAt: '2099-08-17T20:00:00.000Z',
    });
    const queue = new RetryableQueue();
    queue.jobs.set(`reminder-${setup.reservationId}`, {
      name: 'send-reminder',
      data: { reservationId: setup.reservationId },
      options: { jobId: `reminder-${setup.reservationId}`, delay: 1 },
    });
    const worker = makeWorker(prisma, queue);

    expect(
      await worker.processAvailable(10, new Date('2099-08-17T12:30:00.000Z')),
    ).toBe(0);
    expect(
      queue.jobs.get(`reminder-${setup.reservationId}`)?.options.delay,
    ).toBe(1);

    expect(
      await worker.processAvailable(
        10,
        new Date(earlierAvailableAt.getTime() + 1),
      ),
    ).toBe(2);

    expect(
      await prisma.outboxEvent.findMany({
        where: {
          aggregateId: setup.reservationId,
          eventType: REMINDER_RECONCILE_EVENT,
        },
        orderBy: { version: 'asc' },
        select: { version: true, status: true, attempts: true },
      }),
    ).toEqual([
      { version: 1, status: 'PROCESSED', attempts: 1 },
      { version: 2, status: 'PROCESSED', attempts: 1 },
    ]);
    expect(queue.jobs.size).toBe(2);
    expect(
      queue.jobs.get(`reminder-${setup.reservationId}`)?.options.delay,
    ).toBeGreaterThan(1);
  });

  it('supersedes late older and duplicate versions without replacing newer jobs', async () => {
    const setup = await createReservationFixture(prisma, {
      startsAt: new Date('2099-08-17T21:00:00.000Z'),
    });
    tenantIds.push(setup.tenantId);
    await enqueueReminderEvent(prisma, setup, {
      version: 2,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
    });
    const queue = new RetryableQueue();
    const worker = makeWorker(prisma, queue);
    const now = new Date('2099-08-17T12:01:00.000Z');

    expect(await worker.processAvailable(10, now)).toBe(1);
    const currentDelay = queue.jobs.get(`reminder-${setup.reservationId}`)
      ?.options.delay;
    const staleId = await enqueueReminderEvent(prisma, setup, {
      version: 1,
      availableAt: now,
      payloadStartsAt: '2099-08-17T17:00:00.000Z',
    });

    expect(await worker.processAvailable(10, now)).toBe(1);
    expect(
      await prisma.outboxEvent.findUniqueOrThrow({
        where: { id: staleId },
        select: { status: true, attempts: true },
      }),
    ).toEqual({ status: 'SUPERSEDED', attempts: 1 });
    expect(
      queue.jobs.get(`reminder-${setup.reservationId}`)?.options.delay,
    ).toBe(currentDelay);

    const duplicateId = await enqueueReminderEvent(prisma, setup, {
      version: 2,
      availableAt: now,
    });
    expect(await worker.processAvailable(10, now)).toBe(1);
    expect(
      await prisma.outboxEvent.findUniqueOrThrow({
        where: { id: duplicateId },
        select: { status: true, attempts: true },
      }),
    ).toEqual({ status: 'SUPERSEDED', attempts: 1 });
    expect(
      queue.jobs.get(`reminder-${setup.reservationId}`)?.options.delay,
    ).toBe(currentDelay);
  });

  it('fences an expired worker before a takeover can produce stale queue side effects', async () => {
    const setup = await createReservationFixture(prisma);
    tenantIds.push(setup.tenantId);
    const eventId = await enqueueReminderEvent(prisma, setup, {
      version: 1,
      availableAt: new Date('2099-08-17T12:00:00.000Z'),
    });
    const jobs = new Map<string, StoredJob>();
    const staleQueue = new RetryableQueue(jobs);
    const ownerQueue = new RetryableQueue(jobs);
    let reportClaimed: () => void = () => undefined;
    const claimed = new Promise<void>((resolve) => {
      reportClaimed = resolve;
    });
    let releaseStale: () => void = () => undefined;
    const staleRelease = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const staleWorker = makeWorker(prisma, staleQueue, {
      afterClaim: async () => {
        reportClaimed();
        await staleRelease;
      },
    });
    const claimAt = new Date('2099-08-17T12:01:00.000Z');
    const staleAttempt = staleWorker.processAvailable(1, claimAt);
    await claimed;

    const firstLease = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { status: true, attempts: true, processingToken: true },
    });
    expect(firstLease).toMatchObject({ status: 'PROCESSING', attempts: 1 });
    expect(firstLease.processingToken).toEqual(expect.any(String));

    let ownerToken: string | undefined;
    const ownerWorker = makeWorker(prisma, ownerQueue, {
      afterClaim: async (event) => {
        ownerToken = event.processingToken;
      },
    });
    await ownerWorker.processAvailable(1, new Date(claimAt.getTime() + 30_001));
    const ownerTerminal = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: {
        status: true,
        attempts: true,
        processingToken: true,
        processedAt: true,
      },
    });
    expect(ownerTerminal).toMatchObject({
      status: 'PROCESSED',
      attempts: 2,
      processingToken: null,
    });
    expect(ownerToken).toEqual(expect.any(String));
    expect(ownerToken).not.toBe(firstLease.processingToken);

    releaseStale();
    await staleAttempt;

    expect(staleQueue.operations).toEqual([]);
    expect(ownerQueue.operations.length).toBeGreaterThan(0);
    expect(
      await prisma.outboxEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: {
          status: true,
          attempts: true,
          processingToken: true,
          processedAt: true,
        },
      }),
    ).toEqual(ownerTerminal);
  });
});

function makeWorker(
  prisma: PrismaService,
  queue: RetryableQueue,
  hooks: ReminderOutboxReconcilerHooks = {},
) {
  const reminders = new RemindersService(queue as unknown as Queue, prisma);
  return new ReminderOutboxReconcilerService(prisma, reminders, hooks);
}

async function createReservationFixture(
  prisma: PrismaService,
  overrides: {
    status?: ReservationStatus;
    reminderSentAt?: Date | null;
    startsAt?: Date;
  } = {},
) {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const tenant = await prisma.tenant.create({
    data: { name: `Reminder ${suffix}`, slug: `reminder-${suffix}` },
  });
  const restaurant = await prisma.restaurant.create({
    data: {
      tenantId: tenant.id,
      name: 'Reminder restaurant',
      reminderHoursBefore: 2,
    },
  });
  const table = await prisma.table.create({
    data: { restaurantId: restaurant.id, name: 'Only table', capacity: 4 },
  });
  const reservation = await prisma.reservation.create({
    data: {
      tenantId: tenant.id,
      restaurantId: restaurant.id,
      tableId: table.id,
      startsAt: overrides.startsAt ?? new Date('2099-08-17T17:00:00.000Z'),
      durationMinutes: 90,
      partySize: 2,
      status: overrides.status ?? ReservationStatus.REQUESTED,
      channel: Channel.WEB,
      reminderSentAt: overrides.reminderSentAt,
    },
  });
  return {
    tenantId: tenant.id,
    restaurantId: restaurant.id,
    reservationId: reservation.id,
  };
}

async function enqueueReminderEvent(
  prisma: PrismaService,
  setup: {
    tenantId: string;
    restaurantId: string;
    reservationId: string;
  },
  input: {
    version: number;
    availableAt: Date;
    payloadStartsAt?: string;
  },
): Promise<string> {
  const event = await prisma.outboxEvent.create({
    data: {
      eventId: randomUUID(),
      name: REMINDER_RECONCILE_EVENT,
      eventType: REMINDER_RECONCILE_EVENT,
      tenantId: setup.tenantId,
      aggregateType: 'Reservation',
      aggregateId: setup.reservationId,
      occurredAt: input.availableAt,
      version: input.version,
      payload: {
        reservationId: setup.reservationId,
        startsAt: input.payloadStartsAt,
      },
      status: 'QUEUED',
      attempts: 0,
      availableAt: input.availableAt,
    },
  });
  return event.id;
}
