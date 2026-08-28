-- Pilot identities, audit trail, provider events, call records, and outbox envelope.
-- This migration is deliberately additive: existing integration credentials and
-- outbox rows remain available while new fields receive safe legacy defaults.

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'STAFF');

-- CreateEnum
CREATE TYPE "ConversationAutomationState" AS ENUM ('BOT_ACTIVE', 'HUMAN_HANDOFF', 'CLOSED');

-- AlterEnum
ALTER TYPE "MessageStatus" ADD VALUE IF NOT EXISTS 'QUEUED';

-- AlterTable
ALTER TABLE "conversations"
  ADD COLUMN "automationState" "ConversationAutomationState" NOT NULL DEFAULT 'BOT_ACTIVE';

-- AlterTable
ALTER TABLE "integrations"
  ADD COLUMN "encryptedCredentials" BYTEA,
  ADD COLUMN "credentialsKeyVersion" INTEGER;

-- CreateTable
CREATE TABLE "users" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_memberships" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "role" "UserRole" NOT NULL DEFAULT 'STAFF',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorUserId" TEXT,
  "action" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_events" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "payload" JSONB NOT NULL,
  CONSTRAINT "provider_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_sync_records" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "external_sync_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_sessions" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "providerCallId" TEXT NOT NULL,
  "consentedAt" TIMESTAMP(3),
  "outcome" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "call_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_events" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "callSessionId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "call_events_pkey" PRIMARY KEY ("id")
);

-- Add the shared event envelope alongside the legacy client columns. Existing
-- clients continue to use id/name/createdAt and their historical index.
ALTER TABLE "outbox_events"
  ADD COLUMN "eventId" TEXT,
  ADD COLUMN "eventType" TEXT,
  ADD COLUMN "occurredAt" TIMESTAMP(3),
  ADD COLUMN "aggregateType" TEXT NOT NULL DEFAULT 'Legacy',
  ADD COLUMN "aggregateId" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "lastError" TEXT;
UPDATE "outbox_events"
SET
  "eventId" = "id",
  "eventType" = "name",
  "occurredAt" = "createdAt",
  "aggregateType" = 'Legacy',
  "aggregateId" = "id",
  "version" = 1,
  "availableAt" = "createdAt";

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "tenant_memberships_tenantId_userId_key" ON "tenant_memberships"("tenantId", "userId");
CREATE INDEX "tenant_memberships_userId_idx" ON "tenant_memberships"("userId");
CREATE INDEX "audit_events_tenantId_occurredAt_idx" ON "audit_events"("tenantId", "occurredAt");
CREATE INDEX "audit_events_tenantId_targetType_targetId_idx" ON "audit_events"("tenantId", "targetType", "targetId");
CREATE UNIQUE INDEX "provider_events_provider_externalId_eventType_key" ON "provider_events"("provider", "externalId", "eventType");
CREATE INDEX "provider_events_tenantId_receivedAt_idx" ON "provider_events"("tenantId", "receivedAt");
CREATE UNIQUE INDEX "external_sync_records_provider_aggregateType_aggregateId_key" ON "external_sync_records"("provider", "aggregateType", "aggregateId");
CREATE INDEX "external_sync_records_tenantId_aggregateType_aggregateId_idx" ON "external_sync_records"("tenantId", "aggregateType", "aggregateId");
CREATE UNIQUE INDEX "call_sessions_providerCallId_key" ON "call_sessions"("providerCallId");
CREATE UNIQUE INDEX "conversations_id_tenantId_key" ON "conversations"("id", "tenantId");
CREATE INDEX "call_sessions_tenantId_createdAt_idx" ON "call_sessions"("tenantId", "createdAt");
CREATE INDEX "call_sessions_conversationId_tenantId_idx" ON "call_sessions"("conversationId", "tenantId");
CREATE UNIQUE INDEX "call_sessions_id_tenantId_key" ON "call_sessions"("id", "tenantId");
CREATE UNIQUE INDEX "call_events_callSessionId_sequence_key" ON "call_events"("callSessionId", "sequence");
CREATE INDEX "call_events_tenantId_occurredAt_idx" ON "call_events"("tenantId", "occurredAt");
CREATE UNIQUE INDEX "outbox_events_eventId_key" ON "outbox_events"("eventId");
CREATE INDEX "outbox_events_status_availableAt_idx" ON "outbox_events"("status", "availableAt");
CREATE INDEX "outbox_events_tenantId_aggregateType_aggregateId_idx" ON "outbox_events"("tenantId", "aggregateType", "aggregateId");

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "provider_events" ADD CONSTRAINT "provider_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_sync_records" ADD CONSTRAINT "external_sync_records_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_conversationId_tenantId_fkey" FOREIGN KEY ("conversationId", "tenantId") REFERENCES "conversations"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_callSessionId_tenantId_fkey" FOREIGN KEY ("callSessionId", "tenantId") REFERENCES "call_sessions"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
