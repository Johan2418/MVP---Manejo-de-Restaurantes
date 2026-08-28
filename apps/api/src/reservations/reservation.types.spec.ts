import { ReservationPolicyService } from './reservation-policy.service';
import type {
  ReservationCommand,
  ReservationResult,
} from './reservation.types';

describe('reservation policy contracts', () => {
  const policy = new ReservationPolicyService();

  it('converts an offset-free Guayaquil local time to its hand-derived UTC instant', () => {
    // America/Guayaquil is UTC-5 all year: noon local is 17:00 UTC.
    expect(
      policy.toUtc('2026-08-17T12:00', 'America/Guayaquil').toISOString(),
    ).toBe('2026-08-17T17:00:00.000Z');
  });

  it('rejects local strings that contain an offset or do not contain an exact minute', () => {
    expect(() =>
      policy.toUtc('2026-08-17T12:00Z', 'America/Guayaquil'),
    ).toThrow('offset-free');
    expect(() =>
      policy.toUtc('2026-08-17T12:00:30', 'America/Guayaquil'),
    ).toThrow('YYYY-MM-DDTHH:mm');
  });

  it('rejects nonexistent and ambiguous wall times instead of silently choosing an instant', () => {
    expect(() => policy.toUtc('2026-03-08T02:30', 'America/New_York')).toThrow(
      'does not exist',
    );
    expect(() => policy.toUtc('2026-11-01T01:30', 'America/New_York')).toThrow(
      'ambiguous',
    );
  });

  it('exposes a command whose result is either an assigned reservation or alternatives', () => {
    const command: ReservationCommand = {
      tenantId: 'tenant-1',
      restaurantId: 'restaurant-1',
      guest: { name: 'Ana', phone: '+593999999999', email: 'ana@example.com' },
      startsAtLocal: '2026-08-17T12:00',
      partySize: 2,
      channel: 'WEB',
      idempotencyKey: 'booking-1',
    };
    const result: ReservationResult = {
      kind: 'alternatives',
      slots: [],
    };

    expect(command.startsAtLocal).toBe('2026-08-17T12:00');
    expect(result.kind).toBe('alternatives');
  });
});
