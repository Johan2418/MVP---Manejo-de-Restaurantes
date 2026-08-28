import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AuditWrite } from './audit.types';

export type { AuditWrite } from './audit.types';

type AuditClient = Pick<Prisma.TransactionClient, 'auditEvent'>;

const ALLOWED_METADATA_KEYS = new Set([
  'changedFields',
  'fromStatus',
  'method',
  'path',
  'provider',
  'providers',
  'requiredRoles',
  'restaurantId',
  'status',
  'toStatus',
]);

const BLOCKED_KEY_PATTERN =
  /(?:authorization|cookie|credential|password|secret|session|token)/i;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    entry: AuditWrite,
    client: AuditClient = this.prisma,
  ): Promise<void> {
    await client.auditEvent.create({
      data: {
        tenantId: entry.tenantId,
        actorUserId: entry.actorUserId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        metadata: projectMetadata(entry.metadata),
      },
    });
  }
}

function projectMetadata(
  metadata: Record<string, unknown> | undefined,
): Prisma.InputJsonObject {
  if (!metadata) return {};
  return Object.fromEntries(
    Object.entries(metadata)
      .filter(
        ([key, value]) =>
          ALLOWED_METADATA_KEYS.has(key) &&
          !BLOCKED_KEY_PATTERN.test(key) &&
          value !== undefined,
      )
      .map(([key, value]) => [key, redactNestedSecrets(value)]),
  );
}

function redactNestedSecrets(value: unknown): Prisma.InputJsonValue {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(redactNestedSecrets);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(
          ([key, nestedValue]) =>
            !BLOCKED_KEY_PATTERN.test(key) && nestedValue !== undefined,
        )
        .map(([key, nestedValue]) => [key, redactNestedSecrets(nestedValue)]),
    );
  }
  return '[unsupported]';
}
