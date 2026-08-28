import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntegrationsService } from './integrations.service';

describe('IntegrationsService Google OAuth state boundary', () => {
  const issuedContext = {
    tenantId: 'tenant-a',
    restaurantId: 'restaurant-a',
    userId: 'admin-a',
  };

  function createService(state: { issue: jest.Mock; consume: jest.Mock }) {
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const upsert = jest.fn().mockResolvedValue(undefined);
    const exchangeCode = jest.fn().mockResolvedValue({
      credentials: { accessToken: 'access-token' },
      config: { calendarId: 'primary' },
    });
    const vault = {
      seal: jest.fn().mockReturnValue({
        encryptedCredentials: Buffer.from('ciphertext'),
        credentialsKeyVersion: 1,
      }),
    };
    const service = new (
      IntegrationsService as unknown as new (
        ...dependencies: unknown[]
      ) => IntegrationsService
    )(
      queue,
      {
        restaurant: {
          findFirst: jest.fn().mockResolvedValue({ id: 'restaurant-a' }),
        },
        integration: { upsert },
      },
      {
        getAuthUrl: jest.fn(
          (oauthState: string) =>
            `https://google.example/auth?state=${oauthState}`,
        ),
        exchangeCode,
      },
      {},
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: true }),
      vault,
      state,
    );
    return { service, state, exchangeCode, upsert };
  }

  it('issues state through durable storage bound to the authenticated administrator', async () => {
    const state = {
      issue: jest.fn().mockResolvedValue('opaque-signed-nonce'),
      consume: jest.fn(),
    };
    const { service } = createService(state);

    await expect(
      service.getGoogleAuthUrl(
        issuedContext.tenantId,
        issuedContext.restaurantId,
        issuedContext.userId,
      ),
    ).resolves.toEqual({
      url: 'https://google.example/auth?state=opaque-signed-nonce',
    });
    expect(state.issue).toHaveBeenCalledWith(issuedContext);
  });

  it('rejects forged state before exchanging a code or writing an integration', async () => {
    const state = {
      issue: jest.fn(),
      consume: jest
        .fn()
        .mockRejectedValue(new BadRequestException('Invalid OAuth state')),
    };
    const { service, exchangeCode, upsert } = createService(state);
    const forgedState = Buffer.from(
      JSON.stringify({
        tenantId: 'tenant-victim',
        restaurantId: 'restaurant-victim',
      }),
    ).toString('base64url');

    await expect(
      service.handleGoogleCallback('attacker-code', forgedState),
    ).rejects.toThrow(BadRequestException);
    expect(state.consume).toHaveBeenCalledWith(forgedState);
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
