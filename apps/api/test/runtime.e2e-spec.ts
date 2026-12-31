import { NestFactory } from '@nestjs/core';
import { createPilotTestEnv } from './support/test-environment';
import { bootstrapApi } from '../src/main';
import { bootstrapWorker } from '../src/worker';
import { RemindersProcessor } from '../src/reminders/reminders.processor';
import { CalendarSyncProcessor } from '../src/integrations/calendar/calendar-sync.processor';
import { ReminderOutboxReconcilerService } from '../src/reminders/reminder-outbox-reconciler.service';
import { AppModule } from '../src/app.module';

describe('runtime process entry points', () => {
  let logSpy: jest.SpiedFunction<typeof console.log>;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    logSpy.mockRestore();
    jest.restoreAllMocks();
  });

  it('starts the API HTTP listener', async () => {
    const app = {
      useGlobalPipes: jest.fn(),
      use: jest.fn(),
      setGlobalPrefix: jest.fn(),
      enableCors: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
      getHttpServer: jest.fn(),
      getHttpAdapter: jest
        .fn()
        .mockReturnValue({ getInstance: () => ({ set: jest.fn() }) }),
      get: jest.fn().mockReturnValue({ attach: jest.fn() }),
    };
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app as never);

    await bootstrapApi(
      createPilotTestEnv({
        CORS_ORIGINS: 'https://staff.example.com, https://admin.example.com',
      }),
    );

    expect(jest.mocked(app.listen)).toHaveBeenCalledWith(3111);
    expect(jest.mocked(app.enableCors)).toHaveBeenCalledWith({
      origin: ['https://staff.example.com', 'https://admin.example.com'],
      credentials: true,
    });
  });

  it('rejects a missing production CORS allowlist before creating the API', async () => {
    const createSpy = jest.spyOn(NestFactory, 'create');

    await expect(
      bootstrapApi(
        createPilotTestEnv({
          NODE_ENV: 'production',
          PUBLIC_APP_URL: 'https://reservas.example.com',
          API_PUBLIC_URL: 'https://api.reservas.example.com',
          CORS_ORIGINS: undefined,
        }),
      ),
    ).rejects.toThrow('CORS_ORIGINS');
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('registers the real BullMQ processors without opening an HTTP listener', async () => {
    const environment = createPilotTestEnv();
    Object.assign(process.env, environment);

    const workerContext = await bootstrapWorker(environment);

    try {
      expect(workerContext.get(RemindersProcessor).worker.name).toBe(
        'reminders',
      );
      expect(workerContext.get(CalendarSyncProcessor).worker.name).toBe(
        'calendar-sync',
      );
      expect(workerContext.get(ReminderOutboxReconcilerService)).toBeInstanceOf(
        ReminderOutboxReconcilerService,
      );
      expect('getHttpServer' in workerContext).toBe(false);
    } finally {
      await workerContext.close();
    }
  });

  it('keeps BullMQ consumers out of the API process while the worker owns them', async () => {
    const environment = createPilotTestEnv();
    Object.assign(process.env, environment);
    const apiContext = await NestFactory.createApplicationContext(AppModule);
    const workerContext = await bootstrapWorker(environment);

    try {
      expect(() => apiContext.get(RemindersProcessor)).toThrow();
      expect(() => apiContext.get(CalendarSyncProcessor)).toThrow();
      expect(workerContext.get(RemindersProcessor)).toBeInstanceOf(
        RemindersProcessor,
      );
      expect(workerContext.get(CalendarSyncProcessor)).toBeInstanceOf(
        CalendarSyncProcessor,
      );
    } finally {
      await workerContext.close();
      await apiContext.close();
    }
  });
});
