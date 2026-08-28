import { ConfigService } from '@nestjs/config';
import { GoogleCalendarAdapter } from './google-calendar.adapter';

describe('GoogleCalendarAdapter abort propagation', () => {
  const ctx = {
    credentials: { accessToken: 'access-token' },
    config: { calendarId: 'primary' },
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('aborts the legacy GET lookup when the sync signal is cancelled', async () => {
    const fetchMock = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    jest.spyOn(global, 'fetch').mockImplementation(fetchMock);
    const adapter = new GoogleCalendarAdapter(new ConfigService());
    const controller = new AbortController();

    const pending = adapter.upsertEvent(
      ctx,
      {
        summary: 'Reserva',
        start: { dateTime: '2026-08-26T19:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-08-26T20:30:00Z', timeZone: 'UTC' },
        status: 'confirmed',
        reservationId: 'reservation-a',
      },
      controller.signal,
    );

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/events?'),
      expect.objectContaining({ signal: controller.signal }),
    );

    controller.abort();

    await expect(pending).rejects.toThrow('No se pudo contactar con Google');
  });
});
