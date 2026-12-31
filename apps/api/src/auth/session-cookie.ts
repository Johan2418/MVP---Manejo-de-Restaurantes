import { ForbiddenException } from '@nestjs/common';
import type { CookieOptions, Request } from 'express';
import { ConfigService } from '@nestjs/config';

export const SESSION_COOKIE_NAME = 'session';

/**
 * Opciones de la cookie de sesion.
 *
 * `secure` es siempre true: los navegadores tratan http://localhost como
 * contexto seguro, asi que esto no estorba en desarrollo y no deja margen a
 * degradarlo por configuracion en produccion.
 *
 * `sameSite` sale de `SESSION_COOKIE_SAMESITE`. Con web y API en el mismo
 * site (el caso de `localhost:3000` y `localhost:3001`, donde el puerto no
 * cuenta) alcanza `lax`. Al desplegarlos en dominios distintos hace falta
 * `none`, o el navegador deja de enviar la cookie. `validateEnv` ya rechazo
 * los valores invalidos al arrancar, y exige HTTPS para `none` en produccion.
 */
export function sessionCookieOptions(config: ConfigService): CookieOptions {
  const sameSite =
    config.get<string>('SESSION_COOKIE_SAMESITE')?.trim() === 'none'
      ? 'none'
      : 'lax';
  const domain = config.get<string>('SESSION_COOKIE_DOMAIN')?.trim();

  return {
    httpOnly: true,
    secure: true,
    sameSite,
    path: '/',
    ...(domain ? { domain } : {}),
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Rechaza escrituras que llegan desde un sitio ajeno al frontend.
 *
 * CORS no alcanza: un formulario HTML de otro sitio se envia sin preflight, y
 * con `SameSite=none` el navegador le adjunta la cookie. Los navegadores
 * siempre mandan `Origin` en un POST cross-site; su ausencia indica un cliente
 * que no es un navegador. Sin configuracion no se confia en ningun origen.
 */
export function assertTrustedOrigin(
  request: Request,
  config: ConfigService | undefined,
): void {
  const origin = request.headers.origin;
  if (origin === undefined || SAFE_METHODS.has(request.method)) return;

  const trusted = (
    config?.get<string>('CORS_ORIGINS')?.trim() ||
    (config ? 'http://localhost:3000' : '')
  )
    .split(',')
    .map((value) => value.trim());
  if (!trusted.includes(origin)) {
    throw new ForbiddenException('Untrusted request origin');
  }
}

export function readCookie(
  header: string | undefined,
  name: string,
): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [cookieName, ...valueParts] = part.trim().split('=');
    if (cookieName === name) return valueParts.join('=') || null;
  }
  return null;
}
