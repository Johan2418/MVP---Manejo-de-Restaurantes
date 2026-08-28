import { randomBytes } from 'crypto';

export function createPilotTestEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'test',
    DATABASE_URL:
      process.env.DATABASE_URL ??
      'postgresql://reservas:reservas@127.0.0.1:5433/reservas_test',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    SESSION_SECRET:
      'a-test-session-secret-that-is-at-least-thirty-two-characters',
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PUBLIC_APP_URL: 'http://localhost:3000',
    API_PUBLIC_URL: 'http://localhost:3001',
    PORT: '3111',
    ...overrides,
  };
}
