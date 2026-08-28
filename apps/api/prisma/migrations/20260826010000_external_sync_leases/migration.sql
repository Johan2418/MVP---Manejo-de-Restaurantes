-- Prevent concurrent outbound workers from creating duplicate provider events.
-- The lease is deliberately short-lived: failed workers can be retried after
-- expiration and successful workers clear it immediately.
ALTER TABLE "external_sync_records"
  ADD COLUMN "syncLeaseToken" TEXT,
  ADD COLUMN "syncLeaseExpiresAt" TIMESTAMP(3);

CREATE INDEX "external_sync_records_syncLeaseExpiresAt_idx"
  ON "external_sync_records"("syncLeaseExpiresAt");
