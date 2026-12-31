import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { IntegrationProvider, Prisma } from '@prisma/client';
import { IntegrationsService } from './integrations.service';

describe('IntegrationsService credential boundary', () => {
  it('persists OAuth tokens only as authenticated ciphertext', async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const vault = {
      seal: jest.fn().mockReturnValue({
        encryptedCredentials: Buffer.from('oauth-ciphertext'),
        credentialsKeyVersion: 1,
      }),
    };
    const state = {
      consume: jest.fn().mockResolvedValue({
        tenantId: 'tenant-a',
        restaurantId: 'restaurant-a',
        userId: 'admin-a',
      }),
    };
    const service = new IntegrationsService(
      queue as never,
      {
        restaurant: {
          findFirst: jest.fn().mockResolvedValue({ id: 'restaurant-a' }),
        },
        integration: { upsert },
      } as never,
      {
        exchangeCode: jest.fn().mockResolvedValue({
          credentials: {
            accessToken: 'oauth-access-token',
            refreshToken: 'oauth-refresh-token',
          },
          config: { calendarId: 'primary' },
        }),
      } as never,
      {} as never,
      new ConfigService({
        PUBLIC_APP_URL: 'https://app.example.com/',
        GOOGLE_CALENDAR_ENABLED: true,
      }),
      vault as never,
      state as never,
    );

    const { redirectUrl } = await service.handleGoogleCallback(
      'authorization-code',
      'opaque-state',
      { tenantId: 'tenant-a', userId: 'admin-a', role: 'ADMIN' },
    );

    expect(redirectUrl).toBe(
      'https://app.example.com/tenants/tenant-a/restaurants/restaurant-a/integraciones?connected=google',
    );

    expect(vault.seal).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-a',
        restaurantId: 'restaurant-a',
        provider: IntegrationProvider.GOOGLE_CALENDAR,
      },
      expect.objectContaining({ accessToken: 'oauth-access-token' }),
    );
    expect(upsert).toHaveBeenCalledWith({
      where: {
        restaurantId_provider: {
          restaurantId: 'restaurant-a',
          provider: IntegrationProvider.GOOGLE_CALENDAR,
        },
      },
      update: {
        status: 'CONNECTED',
        credentials: Prisma.JsonNull,
        encryptedCredentials: Buffer.from('oauth-ciphertext'),
        credentialsKeyVersion: 1,
        config: { calendarId: 'primary' },
        lastError: null,
      },
      create: {
        tenantId: 'tenant-a',
        restaurantId: 'restaurant-a',
        provider: IntegrationProvider.GOOGLE_CALENDAR,
        status: 'CONNECTED',
        credentials: Prisma.JsonNull,
        encryptedCredentials: Buffer.from('oauth-ciphertext'),
        credentialsKeyVersion: 1,
        config: { calendarId: 'primary' },
      },
    });
  });

  it('does not exchange OAuth code or persist tokens when Google Calendar is disabled', async () => {
    const upsert = jest.fn();
    const exchangeCode = jest.fn();
    const vault = { seal: jest.fn() };
    const service = new IntegrationsService(
      { add: jest.fn() } as never,
      { integration: { upsert } } as never,
      { exchangeCode } as never,
      {} as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: false }),
      vault as never,
      { consume: jest.fn() } as never,
    );
    const state = Buffer.from(
      JSON.stringify({ tenantId: 'tenant-a', restaurantId: 'restaurant-a' }),
    ).toString('base64url');

    await expect(
      service.handleGoogleCallback('authorization-code', state),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(exchangeCode).not.toHaveBeenCalled();
    expect(vault.seal).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
