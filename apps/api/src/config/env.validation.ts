export type SessionCookieSameSite = 'lax' | 'none';

export interface PilotEnv {
  NODE_ENV: string;
  DATABASE_URL: string;
  REDIS_URL: string;
  SESSION_SECRET: string;
  CREDENTIAL_ENCRYPTION_KEY: string;
  PUBLIC_APP_URL: string;
  API_PUBLIC_URL: string;
  PORT: number;
  CORS_ORIGINS: string;
  SESSION_COOKIE_SAMESITE: SessionCookieSameSite;
  SESSION_COOKIE_DOMAIN?: string;
  TWILIO_ENABLED: boolean;
  GOOGLE_CALENDAR_ENABLED: boolean;
  HUBSPOT_ENABLED: boolean;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_PHONE_NUMBER?: string;
  TWILIO_WHATSAPP_NUMBER?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_OAUTH_STATE_SECRET?: string;
  HUBSPOT_ACCESS_TOKEN?: string;
}

type EnvInput = Record<string, string | undefined>;

export function validateEnv(input: EnvInput): PilotEnv {
  const nodeEnv = input.NODE_ENV ?? 'development';
  const env: PilotEnv = {
    NODE_ENV: nodeEnv,
    DATABASE_URL: required(input, 'DATABASE_URL'),
    REDIS_URL: required(input, 'REDIS_URL'),
    SESSION_SECRET: required(input, 'SESSION_SECRET'),
    CREDENTIAL_ENCRYPTION_KEY: required(input, 'CREDENTIAL_ENCRYPTION_KEY'),
    PUBLIC_APP_URL: required(input, 'PUBLIC_APP_URL'),
    API_PUBLIC_URL: required(input, 'API_PUBLIC_URL'),
    PORT: port(input.PORT),
    CORS_ORIGINS: corsOrigins(input.CORS_ORIGINS, nodeEnv),
    SESSION_COOKIE_SAMESITE: sessionCookieSameSite(
      input.SESSION_COOKIE_SAMESITE,
    ),
    TWILIO_ENABLED: enabled(input, 'TWILIO_ENABLED'),
    GOOGLE_CALENDAR_ENABLED: enabled(input, 'GOOGLE_CALENDAR_ENABLED'),
    HUBSPOT_ENABLED: enabled(input, 'HUBSPOT_ENABLED'),
  };

  assertUrl(env.DATABASE_URL, 'DATABASE_URL', ['postgres:', 'postgresql:']);
  assertUrl(env.REDIS_URL, 'REDIS_URL', ['redis:', 'rediss:']);
  assertUrl(env.PUBLIC_APP_URL, 'PUBLIC_APP_URL', ['http:', 'https:']);
  assertUrl(env.API_PUBLIC_URL, 'API_PUBLIC_URL', ['http:', 'https:']);

  if (nodeEnv === 'production') {
    assertUrl(env.PUBLIC_APP_URL, 'PUBLIC_APP_URL', ['https:']);
    assertUrl(env.API_PUBLIC_URL, 'API_PUBLIC_URL', ['https:']);
  }
  if (env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must contain at least 32 characters');
  }
  credentialEncryptionKey(env.CREDENTIAL_ENCRYPTION_KEY);

  // La cookie de sesion siempre se emite con Secure. SameSite=None solo lo
  // aceptan los navegadores sobre HTTPS, asi que en produccion exigimos que
  // ambas URLs publicas sean HTTPS antes de permitir el modo cross-site.
  if (env.SESSION_COOKIE_SAMESITE === 'none' && nodeEnv === 'production') {
    assertUrl(env.PUBLIC_APP_URL, 'PUBLIC_APP_URL', ['https:']);
    assertUrl(env.API_PUBLIC_URL, 'API_PUBLIC_URL', ['https:']);
  }
  const cookieDomain = input.SESSION_COOKIE_DOMAIN?.trim();
  if (cookieDomain) {
    env.SESSION_COOKIE_DOMAIN = sessionCookieDomain(cookieDomain);
  }

  if (env.TWILIO_ENABLED) {
    env.TWILIO_ACCOUNT_SID = required(input, 'TWILIO_ACCOUNT_SID');
    env.TWILIO_AUTH_TOKEN = required(input, 'TWILIO_AUTH_TOKEN');
    env.TWILIO_PHONE_NUMBER = required(input, 'TWILIO_PHONE_NUMBER');
    env.TWILIO_WHATSAPP_NUMBER = required(input, 'TWILIO_WHATSAPP_NUMBER');
  }
  if (env.GOOGLE_CALENDAR_ENABLED) {
    env.GOOGLE_CLIENT_ID = required(input, 'GOOGLE_CLIENT_ID');
    env.GOOGLE_CLIENT_SECRET = required(input, 'GOOGLE_CLIENT_SECRET');
    env.GOOGLE_REDIRECT_URI = required(input, 'GOOGLE_REDIRECT_URI');
    env.GOOGLE_OAUTH_STATE_SECRET = required(
      input,
      'GOOGLE_OAUTH_STATE_SECRET',
    );
    if (Buffer.byteLength(env.GOOGLE_OAUTH_STATE_SECRET, 'utf8') < 32) {
      throw new Error(
        'GOOGLE_OAUTH_STATE_SECRET must contain at least 32 bytes',
      );
    }
  }
  if (env.HUBSPOT_ENABLED) {
    env.HUBSPOT_ACCESS_TOKEN = required(input, 'HUBSPOT_ACCESS_TOKEN');
  }

  return env;
}

function required(input: EnvInput, name: string): string {
  const value = input[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function enabled(input: EnvInput, name: string): boolean {
  const value = input[name] ?? 'false';
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be either true or false`);
}

function port(value: string | undefined): number {
  if (!value) return 3001;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('PORT must be a valid TCP port');
  }
  return parsed;
}

function corsOrigins(value: string | undefined, nodeEnv: string): string {
  const configured = value?.trim();
  if (!configured) {
    if (nodeEnv === 'production') {
      throw new Error('CORS_ORIGINS is required in production');
    }
    return 'http://localhost:3000';
  }

  const origins = configured.split(',').map((origin) => origin.trim());
  if (origins.some((origin) => !origin)) {
    throw new Error('CORS_ORIGINS must not contain empty origins');
  }
  return origins
    .map((origin) => {
      let url: URL;
      try {
        url = new URL(origin);
      } catch {
        throw new Error('CORS_ORIGINS must contain valid HTTP(S) origins');
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.origin !== origin
      ) {
        throw new Error('CORS_ORIGINS must contain valid HTTP(S) origins');
      }
      return url.origin;
    })
    .join(',');
}

function sessionCookieSameSite(
  value: string | undefined,
): SessionCookieSameSite {
  const configured = value?.trim() || 'lax';
  if (configured !== 'lax' && configured !== 'none') {
    throw new Error('SESSION_COOKIE_SAMESITE must be either lax or none');
  }
  return configured;
}

function sessionCookieDomain(value: string): string {
  // Un dominio de cookie es un host, no una URL: sin esquema, puerto ni ruta.
  // Se valida etiqueta por etiqueta y se exige al menos un punto, para que un
  // valor como 'localhost' o 'https://app.example.com' no pase por descuido.
  const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
  const labels = value.split('.');
  if (labels.length < 2 || !labels.every((part) => label.test(part))) {
    throw new Error(
      'SESSION_COOKIE_DOMAIN must be a bare hostname such as example.com',
    );
  }
  return value.toLowerCase();
}

function assertUrl(value: string, name: string, protocols: string[]): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
  if (!protocols.includes(url.protocol)) {
    throw new Error(`${name} must use ${protocols.join(' or ')}`);
  }
}
import { credentialEncryptionKey } from './credential-encryption-key';
