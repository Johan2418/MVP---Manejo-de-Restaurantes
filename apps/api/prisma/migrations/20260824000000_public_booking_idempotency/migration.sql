-- Public booking remains explicitly opt-in: existing restaurants retain NULL.
ALTER TABLE "restaurants"
ADD COLUMN "bookingSlug" TEXT;

CREATE UNIQUE INDEX "restaurants_bookingSlug_key"
ON "restaurants"("bookingSlug");

CREATE TABLE "public_booking_idempotency" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "reservationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_booking_idempotency_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "public_booking_idempotency_scope_idempotencyKey_key"
ON "public_booking_idempotency"("scope", "idempotencyKey");

CREATE INDEX "public_booking_idempotency_restaurantId_createdAt_idx"
ON "public_booking_idempotency"("restaurantId", "createdAt");

ALTER TABLE "public_booking_idempotency"
ADD CONSTRAINT "public_booking_idempotency_restaurantId_fkey"
FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
