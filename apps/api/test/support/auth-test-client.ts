import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';

export interface AuthenticatedTestSession {
  cookie: string;
  userId: string;
  tenantId: string;
}

export async function registerAndLogin(
  app: INestApplication<App>,
  input: { email: string; password: string; tenantName: string },
): Promise<AuthenticatedTestSession> {
  const registration = await request(app.getHttpServer())
    .post('/api/auth/register')
    .send(input)
    .expect(201);
  const registeredPrincipal = readPrincipal(registration.body);

  const authenticatedSession = await login(app, {
    email: input.email,
    password: input.password,
  });

  if (
    authenticatedSession.userId !== registeredPrincipal.userId ||
    authenticatedSession.tenantId !== registeredPrincipal.tenantId
  ) {
    throw new Error('Login principal did not match the registered principal');
  }

  return authenticatedSession;
}

export async function login(
  app: INestApplication<App>,
  input: { email: string; password: string },
): Promise<AuthenticatedTestSession> {
  const response = await request(app.getHttpServer())
    .post('/api/auth/login')
    .send(input)
    .expect(201);
  const principal = readPrincipal(response.body);

  return {
    cookie: readSessionCookie(response.headers['set-cookie']),
    ...principal,
  };
}

function readPrincipal(value: unknown): { userId: string; tenantId: string } {
  if (!value || typeof value !== 'object') {
    throw new Error('Expected an authentication principal response');
  }
  const identity = value as Record<string, unknown>;
  const principal = identity.principal as Record<string, unknown> | undefined;
  if (
    !principal ||
    typeof principal.userId !== 'string' ||
    typeof principal.tenantId !== 'string'
  ) {
    throw new Error('Expected authentication principal identifiers');
  }
  return { userId: principal.userId, tenantId: principal.tenantId };
}

function readSessionCookie(value: unknown): string {
  const cookies = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(cookies)) throw new Error('Expected login session cookie');

  const sessionCookie = cookies.find(
    (cookie): cookie is string =>
      typeof cookie === 'string' && cookie.startsWith('session='),
  );
  if (!sessionCookie) throw new Error('Expected login session cookie');
  return sessionCookie.split(';', 1)[0];
}
