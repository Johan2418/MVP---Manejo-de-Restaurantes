# Reservation exclusion migration deployment

Run the exclusion migration during a maintenance window. The CI deploy job stops
while this migration is pending, so the order is:

1. Pause reservation writes and merges to `main`.
2. Run the command below against production, from a checkout of the commit that
   will be deployed.
3. Re-run the deploy job of the latest commit on `main`. It publishes the
   application code that allocates active reservations to tables.
4. Open that run and confirm that the "Comprobar servicios" step ran and passed.
   A green run is not enough: the job also ends green, without deploying, when
   `main` has a newer commit. In that case, re-run the job of the newer commit.
5. Only then admit reservation writes again.

```sh
npm run prisma:deploy:reservation-exclusion --workspace api
```

The command performs this exact sequence:

1. Refuses to run if the exclusion migration is already recorded as applied.
2. Detects an empty database and skips the backfill only when both legacy
   relations are absent.
3. Fails closed when exactly one legacy relation is absent.
4. Locks the reservation and table relations, assigns the smallest adequate
   available table to each active legacy reservation, and rolls the whole
   backfill back if any reservation is unresolved.
5. Runs `prisma migrate deploy`, whose migration independently rejects any
   active reservation left without a table.

If the command prints `Unresolved active reservation IDs`, do not retry with
manual SQL or mark the migration applied. Keep writes paused, resolve each
listed reservation in the application (add capacity, correct the reservation,
or cancel it), and rerun the command. The backfill transaction is atomic: no
partial assignments remain after this failure.

If the migration itself fails after a successful backfill, leave the database
unchanged from the migration transaction and investigate the reported error.
The backfilled table assignments are intentional, auditable application data;
preserve them while correcting the cause. Keep
maintenance mode enabled until the migration is successfully applied. The
previous application version is still running, so there is nothing to roll back.
