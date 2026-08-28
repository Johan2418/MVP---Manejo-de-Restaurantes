import { Prisma, PrismaClient, ReservationStatus } from '@prisma/client';

type BackfillTable = {
  id: string;
  restaurantId: string;
  capacity: number;
  isActive: boolean;
};

type BackfillReservation = {
  id: string;
  restaurantId: string;
  tableId: string | null;
  startsAt: Date;
  durationMinutes: number;
  partySize: number;
};

type BackfillTransaction = {
  $executeRaw(query: Prisma.Sql): Promise<number>;
  table: {
    findMany(args: unknown): Promise<BackfillTable[]>;
  };
  reservation: {
    findMany(args: unknown): Promise<BackfillReservation[]>;
    updateMany(args: {
      where: {
        id: string;
        restaurantId: string;
        tableId: null;
        startsAt: Date;
        durationMinutes: number;
        partySize: number;
        status: { in: ReservationStatus[] };
      };
      data: { tableId: string };
    }): Promise<{ count: number }>;
  };
};

export type ReservationBackfillClient = {
  $transaction<T>(
    callback: (transaction: BackfillTransaction) => Promise<T>,
  ): Promise<T>;
};

export class UnresolvedActiveReservationsError extends Error {
  constructor(readonly reservationIds: string[]) {
    super(`Unresolved active reservation IDs: ${reservationIds.join(', ')}`);
    this.name = 'UnresolvedActiveReservationsError';
  }
}

type OccupiedRange = { startsAt: number; endsAt: number };

export async function backfillActiveReservationTables(
  prisma: ReservationBackfillClient,
): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw(Prisma.sql`
      LOCK TABLE "tables", "reservations" IN SHARE ROW EXCLUSIVE MODE
    `);
    const reservations = (
      await transaction.reservation.findMany({
        where: {
          status: {
            in: [ReservationStatus.REQUESTED, ReservationStatus.CONFIRMED],
          },
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          restaurantId: true,
          tableId: true,
          startsAt: true,
          durationMinutes: true,
          partySize: true,
        },
      })
    ).sort(
      (left, right) =>
        left.startsAt.getTime() - right.startsAt.getTime() ||
        left.id.localeCompare(right.id),
    );
    const restaurantIds = [
      ...new Set(reservations.map((reservation) => reservation.restaurantId)),
    ];
    const tables = await transaction.table.findMany({
      where: { restaurantId: { in: restaurantIds }, isActive: true },
      orderBy: [{ capacity: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        restaurantId: true,
        capacity: true,
        isActive: true,
      },
    });
    const tableById = new Map(tables.map((table) => [table.id, table]));
    const occupied = new Map<string, OccupiedRange[]>();
    const unresolved = new Set<string>();

    for (const reservation of reservations.filter((item) => item.tableId)) {
      const table = tableById.get(reservation.tableId as string);
      const range = reservationRange(reservation);
      const existingRanges = occupied.get(reservation.tableId as string) ?? [];
      if (
        !table ||
        !table.isActive ||
        table.restaurantId !== reservation.restaurantId ||
        table.capacity < reservation.partySize ||
        existingRanges.some((existing) => overlaps(existing, range))
      ) {
        unresolved.add(reservation.id);
        continue;
      }
      existingRanges.push(range);
      occupied.set(reservation.tableId as string, existingRanges);
    }

    for (const reservation of reservations.filter((item) => !item.tableId)) {
      const range = reservationRange(reservation);
      const candidate = tables
        .filter(
          (table) =>
            table.isActive &&
            table.restaurantId === reservation.restaurantId &&
            table.capacity >= reservation.partySize,
        )
        .sort(
          (left, right) =>
            left.capacity - right.capacity || left.id.localeCompare(right.id),
        )
        .find((table) =>
          (occupied.get(table.id) ?? []).every(
            (existing) => !overlaps(existing, range),
          ),
        );
      if (!candidate) {
        unresolved.add(reservation.id);
        continue;
      }
      const update = await transaction.reservation.updateMany({
        where: {
          id: reservation.id,
          restaurantId: reservation.restaurantId,
          tableId: null,
          startsAt: reservation.startsAt,
          durationMinutes: reservation.durationMinutes,
          partySize: reservation.partySize,
          status: {
            in: [ReservationStatus.REQUESTED, ReservationStatus.CONFIRMED],
          },
        },
        data: { tableId: candidate.id },
      });
      if (update.count !== 1) {
        unresolved.add(reservation.id);
        continue;
      }
      const existingRanges = occupied.get(candidate.id) ?? [];
      existingRanges.push(range);
      occupied.set(candidate.id, existingRanges);
    }

    if (unresolved.size > 0) {
      throw new UnresolvedActiveReservationsError([...unresolved].sort());
    }
  });
}

function reservationRange(reservation: BackfillReservation): OccupiedRange {
  return {
    startsAt: reservation.startsAt.getTime(),
    endsAt:
      reservation.startsAt.getTime() + reservation.durationMinutes * 60_000,
  };
}

function overlaps(left: OccupiedRange, right: OccupiedRange): boolean {
  return left.startsAt < right.endsAt && left.endsAt > right.startsAt;
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await backfillActiveReservationTables(prisma);
    console.log('Active reservation table backfill completed.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main();
}
