ALTER TABLE "public_booking_idempotency"
ADD COLUMN "expiresAt" TIMESTAMP(3);

UPDATE "public_booking_idempotency"
SET "expiresAt" = "createdAt" + INTERVAL '24 hours'
WHERE "expiresAt" IS NULL;

ALTER TABLE "public_booking_idempotency"
ALTER COLUMN "expiresAt" SET NOT NULL;

CREATE INDEX "public_booking_idempotency_expiresAt_idx"
ON "public_booking_idempotency"("expiresAt");
