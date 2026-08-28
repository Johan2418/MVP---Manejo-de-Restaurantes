# Reservation exclusion migration deployment

Run the exclusion migration during a maintenance window, after deploying the
application code that allocates active reservations to tables and before
admitting reservation writes again.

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
preserve them while correcting the cause. Roll back application deployment or
keep maintenance mode enabled until the migration is successfully applied.
