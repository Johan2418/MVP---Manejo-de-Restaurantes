import { NestFactory } from '@nestjs/core';
import { INestApplicationContext } from '@nestjs/common';
import { WorkerModule } from './worker.module';
import { validateEnv } from './config/env.validation';

export async function bootstrapWorker(
  environment: Record<string, string | undefined> = process.env,
): Promise<INestApplicationContext> {
  validateEnv(environment);
  const app = await NestFactory.createApplicationContext(WorkerModule);
  console.log('BullMQ processors registered; worker is ready');
  return app;
}

if (require.main === module) {
  void bootstrapWorker();
}
