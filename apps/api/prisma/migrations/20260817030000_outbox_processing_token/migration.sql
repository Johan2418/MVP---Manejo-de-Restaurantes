-- Additive fencing token for leased outbox consumers. Existing rows remain valid.
ALTER TABLE "outbox_events"
ADD COLUMN "processingToken" TEXT;
