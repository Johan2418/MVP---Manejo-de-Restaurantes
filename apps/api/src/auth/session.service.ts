import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';
import { UserRole } from '../prisma/prisma-types';
import { AuthenticatedSession, SessionPrincipal } from './auth.types';

const SESSION_KEY_PREFIX = 'auth:session:';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

@Injectable()
export class SessionService implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly secret: string;

  constructor(config: ConfigService) {
    this.secret = config.getOrThrow<string>('SESSION_SECRET');
    this.redis = new Redis(config.getOrThrow<string>('REDIS_URL'), {
      maxRetriesPerRequest: 1,
    });
  }

  async create(principal: SessionPrincipal): Promise<AuthenticatedSession> {
    const sessionId = randomBytes(32).toString('base64url');
    const signedSessionId = `${sessionId}.${this.sign(sessionId)}`;
    await this.redis.set(
      this.key(sessionId),
      JSON.stringify(principal),
      'EX',
      SESSION_TTL_SECONDS,
    );
    return { principal, sessionId, signedSessionId };
  }

  async resolve(signedSessionId: string): Promise<SessionPrincipal | null> {
    const sessionId = this.verify(signedSessionId);
    if (!sessionId) return null;

    const serialized = await this.redis.get(this.key(sessionId));
    if (!serialized) return null;

    try {
      return parsePrincipal(JSON.parse(serialized) as unknown);
    } catch {
      return null;
    }
  }

  async destroy(sessionId: string): Promise<void> {
    if (!OPAQUE_ID_PATTERN.test(sessionId)) return;
    await this.redis.del(this.key(sessionId));
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  private sign(sessionId: string): string {
    return createHmac('sha256', this.secret)
      .update(sessionId)
      .digest('base64url');
  }

  private verify(signedSessionId: string): string | null {
    const parts = signedSessionId.split('.');
    if (parts.length !== 2) return null;
    const [sessionId, providedSignature] = parts;
    if (
      !OPAQUE_ID_PATTERN.test(sessionId) ||
      !OPAQUE_ID_PATTERN.test(providedSignature)
    ) {
      return null;
    }
    const expectedSignature = this.sign(sessionId);
    if (
      !timingSafeEqual(
        Buffer.from(providedSignature),
        Buffer.from(expectedSignature),
      )
    ) {
      return null;
    }
    return sessionId;
  }

  private key(sessionId: string): string {
    return `${SESSION_KEY_PREFIX}${sessionId}`;
  }
}

function parsePrincipal(value: unknown): SessionPrincipal | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.userId !== 'string' ||
    typeof candidate.tenantId !== 'string' ||
    (candidate.role !== UserRole.ADMIN && candidate.role !== UserRole.STAFF)
  ) {
    return null;
  }
  return {
    userId: candidate.userId,
    tenantId: candidate.tenantId,
    role: candidate.role,
  };
}
