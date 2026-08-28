import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { GoogleOAuthCallbackController } from './integrations.controller';
import { IntegrationsModule } from './integrations.module';

describe('Google Calendar feature gate', () => {
  it('does not dispatch an OAuth callback when Google Calendar is disabled', async () => {
    const integrations = { handleGoogleCallback: jest.fn() };
    const controller = new GoogleOAuthCallbackController(
      integrations as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: false }),
    );

    await expect(
      controller.callback(
        { tenantId: 'tenant-a', userId: 'admin-a', role: 'ADMIN' },
        'authorization-code',
        'oauth-state',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(integrations.handleGoogleCallback).not.toHaveBeenCalled();
  });

  it('does not schedule the calendar worker when Google Calendar is disabled', async () => {
    const queue = { upsertJobScheduler: jest.fn() };
    const module = new IntegrationsModule(
      queue as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: false }),
    );

    await module.onApplicationBootstrap();

    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
  });

  it('schedules the calendar worker when Google Calendar is enabled', async () => {
    const queue = {
      upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
    };
    const module = new IntegrationsModule(
      queue as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: true }),
    );

    await module.onApplicationBootstrap();

    expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(1);
  });
});
