import { ConfigService } from '@nestjs/config';
import { IntegrationProvider } from '@prisma/client';
import { randomBytes } from 'crypto';
import {
  CredentialVaultError,
  ProviderCredentialVaultService,
} from './provider-credential-vault.service';

const context = {
  tenantId: 'tenant-a',
  restaurantId: 'restaurant-a',
  provider: IntegrationProvider.GOOGLE_CALENDAR,
};
const credentials = {
  accessToken: 'oauth-access-token',
  refreshToken: 'oauth-refresh-token',
  expiresAt: 1_800_000_000_000,
};

const testKey = randomBytes(32).toString('base64');
const differentTestKey = randomBytes(32).toString('base64');

function vault(key = testKey): ProviderCredentialVaultService {
  return new ProviderCredentialVaultService(
    new ConfigService({ CREDENTIAL_ENCRYPTION_KEY: key }),
  );
}

describe('ProviderCredentialVaultService', () => {
  it.each([
    'test-credential-encryption-key',
    'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHw==',
  ])(
    'rejects an invalid configured encryption key before it can encrypt',
    (key) => {
      expect(() => vault(key)).toThrow('CREDENTIAL_ENCRYPTION_KEY');
    },
  );

  it('seals provider secrets using distinct nonce-backed ciphertext and opens only with matching AAD', () => {
    const service = vault();
    const first = service.seal(context, credentials);
    const second = service.seal(context, credentials);

    expect(first.credentialsKeyVersion).toBe(1);
    expect(first.encryptedCredentials).toBeInstanceOf(Uint8Array);
    expect(
      Buffer.from(first.encryptedCredentials).equals(
        Buffer.from(second.encryptedCredentials),
      ),
    ).toBe(false);
    expect(
      Buffer.from(first.encryptedCredentials).toString('utf8'),
    ).not.toContain(credentials.accessToken);
    expect(service.open(context, first)).toEqual(credentials);
  });

  it.each([
    ['a different encryption key', () => vault(differentTestKey)],
    ['a changed tenant', () => vault()],
  ])('fails closed for %s', (_description, otherVault) => {
    const sealed = vault().seal(context, credentials);
    const attemptedContext =
      _description === 'a changed tenant'
        ? { ...context, tenantId: 'tenant-b' }
        : context;

    expect(() => otherVault().open(attemptedContext, sealed)).toThrow(
      CredentialVaultError,
    );
  });

  it('fails closed for an unsupported key version or altered authenticated ciphertext', () => {
    const service = vault();
    const sealed = service.seal(context, credentials);
    const tampered = Uint8Array.from(sealed.encryptedCredentials);
    tampered[tampered.length - 1] ^= 1;

    expect(() =>
      service.open(context, { ...sealed, credentialsKeyVersion: 2 }),
    ).toThrow(CredentialVaultError);
    expect(() =>
      service.open(context, { ...sealed, encryptedCredentials: tampered }),
    ).toThrow(CredentialVaultError);
  });
});
