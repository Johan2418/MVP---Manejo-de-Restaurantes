import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  function fixture() {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };
    const config = { get: jest.fn() };
    const outbox = {
      metrics: jest.fn().mockResolvedValue({
        pending: 0,
        retry: 0,
        dlq: 0,
        oldestRetryAt: null,
      }),
    };
    const controller = new HealthController(
      prisma as never,
      config as never,
      outbox as never,
    );
    return { controller };
  }

  it('keeps API health ready when its separately deployed worker heartbeat is absent', async () => {
    const { controller } = fixture();
    jest.spyOn(controller as never, 'redisStatus' as never).mockResolvedValue({
      status: 'up',
      heartbeat: null,
    } as never);

    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      database: 'up',
      redis: 'up',
      outbox: { dlq: 0 },
    });
  });

  it('reports worker readiness separately when the heartbeat is absent', async () => {
    const { controller } = fixture();
    jest.spyOn(controller as never, 'redisStatus' as never).mockResolvedValue({
      status: 'up',
      heartbeat: null,
    } as never);

    await expect(controller.worker()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
