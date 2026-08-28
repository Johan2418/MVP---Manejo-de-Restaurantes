-- Active reservation allocation is a PostgreSQL invariant. For an existing
-- database, run `npm run prisma:deploy:reservation-exclusion --workspace api`.
-- It backfills first and refuses to deploy with unresolved reservation IDs.
BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "restaurants"
  ADD COLUMN "minimumLeadMinutes" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "maxPartySize" INTEGER NOT NULL DEFAULT 12;

DO $$
DECLARE
  unresolved_ids TEXT;
BEGIN
  SELECT string_agg("id", ', ' ORDER BY "startsAt", "id")
  INTO unresolved_ids
  FROM "reservations"
  WHERE "status" IN ('REQUESTED', 'CONFIRMED')
    AND "tableId" IS NULL;

  IF unresolved_ids IS NOT NULL THEN
    RAISE EXCEPTION 'Unresolved active reservation IDs: %', unresolved_ids
      USING ERRCODE = '23514';
  END IF;
END
$$;

ALTER TABLE "reservations"
  ADD CONSTRAINT "reservations_active_table_required"
  CHECK (
    "status" NOT IN ('REQUESTED', 'CONFIRMED') OR "tableId" IS NOT NULL
  );

ALTER TABLE "reservations"
  ADD CONSTRAINT "reservations_active_table_exclusion"
  EXCLUDE USING gist (
    "tableId" WITH =,
    tstzrange(
      "startsAt" AT TIME ZONE 'UTC',
      ("startsAt" + "durationMinutes" * INTERVAL '1 minute') AT TIME ZONE 'UTC',
      '[)'
    ) WITH &&
  )
  WHERE ("status" IN ('REQUESTED', 'CONFIRMED'));

COMMIT;
