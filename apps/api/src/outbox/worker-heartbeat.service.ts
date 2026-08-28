import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const WORKER_HEARTBEAT_KEY = 'reservas:worker:heartbeat';
const HEARTBEAT_TTL_SECONDS = 30;

/** A TTL lease makes a stopped worker observable without retaining stale state. */
@Injectable()
export class WorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private client?: Redis;
  private timer?: NodeJS.Timeout;

  constructor(private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    this.client = new Redis(
      this.config.get<string>('REDIS_URL', 'redis://localhost:6379'),
      { maxRetriesPerRequest: 1 },
    );
    this.client.on('error', (error: Error) => {
      this.logger.warn(
        `Worker heartbeat Redis connection error: ${error.message}`,
      );
    });
    await this.beat();
    this.timer = setInterval(() => void this.beat(), 10_000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.client?.quit();
  }

  private async beat(): Promise<void> {
    try {
      await this.client?.set(
        WORKER_HEARTBEAT_KEY,
        new Date().toISOString(),
        'EX',
        HEARTBEAT_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `Worker heartbeat write failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
