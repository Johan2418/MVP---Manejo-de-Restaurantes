import { ReservationStatus } from '@prisma/client';
import {
  backfillActiveReservationTables,
  type ReservationBackfillClient,
  UnresolvedActiveReservationsError,
} from '../prisma/scripts/backfill-active-reservation-tables';

describe('backfillActiveReservationTables', () => {
  it('rolls back and reports every unresolved active reservation ID', async () => {
    const updateMany = jest.fn();
    const prisma: ReservationBackfillClient = {
      $transaction: async <T>(callback: (transaction: never) => Promise<T>) =>
        callback({
          $executeRaw: jest.fn(),
          table: { findMany: jest.fn().mockResolvedValue([]) },
          reservation: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'unresolved-reservation',
                restaurantId: 'restaurant-1',
                tableId: null,
                startsAt: new Date('2026-08-17T12:00:00.000Z'),
                durationMinutes: 60,
                partySize: 2,
                status: ReservationStatus.CONFIRMED,
              },
            ]),
            updateMany,
          },
        } as never),
    };

    await expect(backfillActiveReservationTables(prisma)).rejects.toEqual(
      expect.objectContaining<Partial<UnresolvedActiveReservationsError>>({
        name: 'UnresolvedActiveReservationsError',
        reservationIds: ['unresolved-reservation'],
      }),
    );
    expect(updateMany).not.toHaveBeenCalled();
  });
});
