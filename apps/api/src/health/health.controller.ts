import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxOperationsService } from '../outbox/outbox-operations.service';
import { WORKER_HEARTBEAT_KEY } from '../outbox/worker-heartbeat.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly outbox: OutboxOperationsService,
  ) {}

  /** GET /api/health — comprueba base de datos y Redis. */
  @Get()
  async check() {
    const checks: Record<string, string> = {};

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = 'up';
    } catch {
      checks.database = 'down';
    }

    const redis = await this.redisStatus();
    checks.redis = redis.status;
    const outbox = await this.outbox.metrics().catch(() => null);
    if (outbox) {
      checks.outbox = outbox.dlq === 0 ? 'up' : 'degraded';
    } else {
      checks.outbox = 'down';
    }

    const healthy =
      checks.database === 'up' &&
      checks.redis === 'up' &&
      checks.outbox === 'up';
    if (!healthy) {
      throw new ServiceUnavailableException({
        status: 'degraded',
        ...checks,
        outbox,
      });
    }

    return { status: 'ok', uptime: process.uptime(), ...checks, outbox };
  }

  /** GET /api/health/worker — readiness of the separately deployed worker. */
  @Get('worker')
  async worker() {
    const redis = await this.redisStatus();
    if (redis.status !== 'up' || !redis.heartbeat) {
      throw new ServiceUnavailableException({
        status: 'degraded',
        redis: redis.status,
        worker: 'down',
      });
    }
    return { status: 'ok', redis: redis.status, worker: 'up' };
  }

  /** Conexión fail-fast para el chequeo (no bloquea si Redis está caído). */
  private async redisStatus(): Promise<{
    status: string;
    heartbeat: string | null;
  }> {
    const url = this.config.get<string>('REDIS_URL', 'redis://localhost:6379');
    // Espera a que la conexión se establezca (cola activa) con un presupuesto
    // corto de reintentos: ~1s antes de declarar Redis caído.
    const redis = new Redis(url, {
      retryStrategy: (times) => (times > 5 ? null : 200),
    });
    try {
      await redis.ping();
      return { status: 'up', heartbeat: await redis.get(WORKER_HEARTBEAT_KEY) };
    } catch {
      return { status: 'down', heartbeat: null };
    } finally {
      redis.disconnect();
    }
  }
}
