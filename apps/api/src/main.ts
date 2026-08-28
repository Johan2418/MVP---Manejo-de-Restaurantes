import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import { AppModule } from './app.module';
import { validateEnv } from './config/env.validation';

export async function bootstrapApi(
  environment: Record<string, string | undefined> = process.env,
): Promise<void> {
  const env = validateEnv(environment);
  const app = await NestFactory.create(AppModule);
  configureTrustedProxy(app);

  // Validación y transformación de DTOs (class-validator + class-transformer)
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Webhooks de Twilio llegan como application/x-www-form-urlencoded.
  app.use(express.urlencoded({ extended: false }));

  // Todos los endpoints bajo /api (ej. /api/health)
  app.setGlobalPrefix('api');

  // CORS: orígenes del frontend (ver .env)
  const origins = env.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });

  // NOTA: algunas máquinas tienen PORT en el entorno del sistema; validar siempre.
  await app.listen(env.PORT);

  console.log(`API escuchando en http://localhost:${env.PORT}/api`);
}

export function configureTrustedProxy(app: INestApplication): void {
  const expressApplication = app.getHttpAdapter().getInstance() as {
    set(setting: string, value: number): void;
  };
  expressApplication.set('trust proxy', 1);
}

if (require.main === module) {
  void bootstrapApi();
}
