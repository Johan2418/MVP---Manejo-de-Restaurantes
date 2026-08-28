import {
  ACTIVE_RESERVATION_STATUSES,
  MESSAGE_STATUSES,
  RESERVATION_STATUSES,
  type AuditEvent,
  type CallEvent,
  type CallSession,
  type ConversationAutomationState,
  type ExternalCrmContact,
  type ExternalSyncRecord,
  type OutboxEvent,
  type ProviderEvent,
  type UserRole,
} from './index';

describe("reservation status contract", () => {
  it("keeps every active status within the persisted status vocabulary", () => {
    expect(ACTIVE_RESERVATION_STATUSES).toEqual(["REQUESTED", "CONFIRMED"]);
    expect(
      ACTIVE_RESERVATION_STATUSES.every((status) =>
        RESERVATION_STATUSES.includes(status),
      ),
    ).toBe(true);
  });
});

describe('pilot shared contracts', () => {
  it('exposes the queued message state and type-safe pilot event envelopes', () => {
    const role: UserRole = 'ADMIN';
    const automationState: ConversationAutomationState = 'HUMAN_HANDOFF';
    const providerEvent: ProviderEvent = {
      provider: 'TWILIO',
      externalId: 'SM123',
      eventType: 'message.received',
      receivedAt: '2026-08-17T00:00:00.000Z',
      payload: { body: 'Hola' },
    };
    const callSession: CallSession = {
      id: 'call-session-1',
      conversationId: 'conversation-1',
      providerCallId: 'CA123',
      consentedAt: null,
      outcome: null,
    };
    const callEvent: CallEvent = {
      callSessionId: callSession.id,
      sequence: 1,
      kind: 'call.started',
      payload: {},
      occurredAt: '2026-08-17T00:00:00.000Z',
    };
    const auditEvent: AuditEvent = {
      id: 'audit-1',
      tenantId: 'tenant-1',
      actorUserId: null,
      action: 'reservation.created',
      targetType: 'Reservation',
      targetId: 'reservation-1',
      metadata: {},
      occurredAt: '2026-08-17T00:00:00.000Z',
    };
    const crmContact: ExternalCrmContact = {
      provider: 'HUBSPOT',
      externalId: 'hubspot-1',
      guestId: 'guest-1',
    };
    const syncRecord: ExternalSyncRecord = {
      provider: 'HUBSPOT',
      aggregateType: 'Guest',
      aggregateId: crmContact.guestId,
      externalId: crmContact.externalId,
      version: 1,
    };
    const outboxEvent: OutboxEvent = {
      eventId: 'event-1',
      tenantId: auditEvent.tenantId,
      aggregateType: syncRecord.aggregateType,
      aggregateId: syncRecord.aggregateId,
      eventType: providerEvent.eventType,
      occurredAt: callEvent.occurredAt,
      version: syncRecord.version,
      payload: providerEvent.payload,
    };

    expect(MESSAGE_STATUSES).toContain('QUEUED');
    expect({ role, automationState, outboxEvent }).toEqual({
      role: 'ADMIN',
      automationState: 'HUMAN_HANDOFF',
      outboxEvent: expect.objectContaining({ eventId: 'event-1', version: 1 }),
    });
  });
});
