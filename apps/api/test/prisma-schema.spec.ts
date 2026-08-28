import { Prisma } from '@prisma/client';

type PrismaModel = (typeof Prisma.dmmf.datamodel.models)[number];

function model(name: string): PrismaModel {
  const result = Prisma.dmmf.datamodel.models.find(
    (candidate) => candidate.name === name,
  );

  if (!result) {
    throw new Error(`Missing Prisma model: ${name}`);
  }

  return result;
}

describe('pilot identity and event persistence schema', () => {
  it('exports the pilot enum vocabularies', () => {
    const enumValues = (name: string) =>
      Prisma.dmmf.datamodel.enums
        .find((candidate) => candidate.name === name)
        ?.values.map((value) => value.name);

    expect(enumValues('UserRole')).toEqual(['ADMIN', 'STAFF']);
    expect(enumValues('ConversationAutomationState')).toEqual([
      'BOT_ACTIVE',
      'HUMAN_HANDOFF',
      'CLOSED',
    ]);
    expect(enumValues('MessageStatus')).toContain('QUEUED');
  });

  it('persists the pilot identity and event models', () => {
    expect(
      [
        'User',
        'TenantMembership',
        'AuditEvent',
        'ProviderEvent',
        'ExternalSyncRecord',
        'CallSession',
        'CallEvent',
      ].every((name) =>
        Prisma.dmmf.datamodel.models.some(
          (candidate) => candidate.name === name,
        ),
      ),
    ).toBe(true);
  });

  it('deduplicates memberships and provider events at their persistence boundaries', () => {
    expect(model('TenantMembership').uniqueIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['tenantId', 'userId'] }),
      ]),
    );
    expect(model('ProviderEvent').uniqueIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fields: ['provider', 'externalId', 'eventType'],
        }),
      ]),
    );
  });

  it('uses a dedicated call identifier instead of the message provider identifier contract', () => {
    const callSession = model('CallSession');

    expect(
      callSession.fields.find((field) => field.name === 'providerSid'),
    ).toBeUndefined();
    expect(
      callSession.fields.find((field) => field.name === 'providerCallId')
        ?.isUnique,
    ).toBe(true);
  });

  it('exposes the additive outbox envelope without removing the legacy client columns', () => {
    const fieldNames = model('OutboxEvent').fields.map((field) => field.name);

    expect(fieldNames).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'createdAt',
        'eventId',
        'eventType',
        'occurredAt',
        'processingToken',
      ]),
    );
  });

  it('binds calls to parents from the same tenant', () => {
    const callSessionConversation = model('CallSession').fields.find(
      (field) => field.name === 'conversation',
    ) as PrismaModel['fields'][number] & { relationFromFields?: string[] };
    const callEventSession = model('CallEvent').fields.find(
      (field) => field.name === 'callSession',
    ) as PrismaModel['fields'][number] & { relationFromFields?: string[] };

    expect(callSessionConversation.relationFromFields).toEqual([
      'conversationId',
      'tenantId',
    ]);
    expect(callEventSession.relationFromFields).toEqual([
      'callSessionId',
      'tenantId',
    ]);
    expect(model('Conversation').uniqueIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['id', 'tenantId'] }),
      ]),
    );
    expect(model('CallSession').uniqueIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['id', 'tenantId'] }),
      ]),
    );
  });

  it('prevents deletion of a user referenced by an audit event', () => {
    const actor = model('AuditEvent').fields.find(
      (field) => field.name === 'actorUser',
    ) as PrismaModel['fields'][number] & { relationOnDelete?: string };

    expect(actor.relationOnDelete).toBe('Restrict');
  });

  it('keeps public booking access opt-in and idempotency restaurant-scoped', () => {
    const restaurant = model('Restaurant');
    const idempotency = model('PublicBookingIdempotency');

    expect(
      restaurant.fields.find((field) => field.name === 'bookingSlug'),
    ).toMatchObject({ isRequired: false, isUnique: true });
    expect(
      restaurant.fields.find(
        (field) => field.name === 'publicBookingIdempotency',
      ),
    ).toBeDefined();
    expect(idempotency.uniqueIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['scope', 'idempotencyKey'] }),
      ]),
    );
    expect(
      idempotency.fields.find((field) => field.name === 'restaurant'),
    ).toMatchObject({ relationOnDelete: 'Cascade' });
  });
});
