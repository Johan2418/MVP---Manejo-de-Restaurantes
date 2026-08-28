import { createPilotTestEnv } from '../../test/support/test-environment';
import { randomBytes } from 'crypto';
import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  it('rejects an insecure public application URL in production', () => {
    expect(() =>
      validateEnv(
        createPilotTestEnv({
          NODE_ENV: 'production',
          PUBLIC_APP_URL: 'http://reservas.example.com',
          CORS_ORIGINS: 'https://staff.example.com',
        }),
      ),
    ).toThrow('PUBLIC_APP_URL');
  });

  it('rejects a short session secret', () => {
    expect(() =>
      validateEnv(createPilotTestEnv({ SESSION_SECRET: 'too-short' })),
    ).toThrow('SESSION_SECRET');
  });

  it('rejects a missing credential encryption key', () => {
    expect(() =>
      validateEnv(createPilotTestEnv({ CREDENTIAL_ENCRYPTION_KEY: undefined })),
    ).toThrow('CREDENTIAL_ENCRYPTION_KEY');
  });

  it.each([
    ['a short value', 'too-short'],
    ['the retired test placeholder', 'test-credential-encryption-key'],
    [
      'the environment template placeholder',
      'replace-with-a-random-credential-encryption-key',
    ],
    [
      'the retired deterministic test fixture',
      'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=',
    ],
    ['a base64 value that decodes to fewer than 32 bytes', 'c2hvcnQta2V5'],
  ])('rejects %s as a credential encryption key', (_description, key) => {
    expect(() =>
      validateEnv(createPilotTestEnv({ CREDENTIAL_ENCRYPTION_KEY: key })),
    ).toThrow('CREDENTIAL_ENCRYPTION_KEY');
  });

  it('accepts a canonical base64-encoded 32-byte credential encryption key', () => {
    const key = randomBytes(32).toString('base64');
    expect(
      validateEnv(
        createPilotTestEnv({
          CREDENTIAL_ENCRYPTION_KEY: key,
        }),
      ).CREDENTIAL_ENCRYPTION_KEY,
    ).toBe(key);
  });

  it('requires Twilio credentials when Twilio is enabled', () => {
    expect(() =>
      validateEnv(
        createPilotTestEnv({
          TWILIO_ENABLED: 'true',
          TWILIO_ACCOUNT_SID: undefined,
        }),
      ),
    ).toThrow('TWILIO_ACCOUNT_SID');
  });

  it('requires a 32-byte OAuth state signing secret when Google is enabled', () => {
    expect(() =>
      validateEnv(
        createPilotTestEnv({
          GOOGLE_CALENDAR_ENABLED: 'true',
          GOOGLE_CLIENT_ID: 'google-client',
          GOOGLE_CLIENT_SECRET: 'google-secret',
          GOOGLE_REDIRECT_URI:
            'https://api.example.com/api/integrations/google/callback',
          GOOGLE_OAUTH_STATE_SECRET: 'too-short',
        }),
      ),
    ).toThrow('GOOGLE_OAUTH_STATE_SECRET');
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['malformed', 'https://staff.example.com/path'],
  ])(
    'rejects a %s credentialed CORS allowlist in production',
    (_description, corsOrigins) => {
      expect(() =>
        validateEnv(
          createPilotTestEnv({
            NODE_ENV: 'production',
            PUBLIC_APP_URL: 'https://reservas.example.com',
            API_PUBLIC_URL: 'https://api.reservas.example.com',
            CORS_ORIGINS: corsOrigins,
          }),
        ),
      ).toThrow('CORS_ORIGINS');
    },
  );

  it('accepts explicit valid local development origins', () => {
    expect(
      validateEnv(
        createPilotTestEnv({
          CORS_ORIGINS: 'http://localhost:3000, http://127.0.0.1:3000',
        }),
      ).CORS_ORIGINS,
    ).toBe('http://localhost:3000,http://127.0.0.1:3000');
  });
});
