> **Status (2026-08).** Historical document. The checkboxes below were never
> ticked during execution, so **they do not reflect progress**. Tasks 1-10 are
> largely implemented; task 11 (HubSpot) was never started; tasks 13-14 (IVR and
> AI voice) remain out of scope. The state verified against the code lives in
> [PLAN.md, "Estado real"](../../../PLAN.md#estado-real-2026-08).

# Ecuador Restaurant Reservations Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the current reservation prototype into a secure, reliable, single-restaurant Ecuador pilot for internal staff, public web booking, WhatsApp, Google Calendar mirroring, and HubSpot export.

**Architecture:** Keep the NestJS/Next.js modular monolith and deploy the same API codebase as separate Railway API and worker processes; this is not a microservice split. Route every reservation mutation through one `ReservationApplicationService`; durable outbox records then drive worker-owned provider adapters. PostgreSQL remains the transactional source of truth, while CRM and calendar integrations are outbound-only mirrors.

**Tech Stack:** Node.js 20+, TypeScript, NestJS 11, Next.js 16, PostgreSQL 16, Prisma 6, Redis 7, BullMQ 6, Railway, Twilio, Google Calendar API, HubSpot Private Apps, Argon2id.

**Spec:** `PLAN.md` plus the approved pilot requirements supplied on 2026-08-17.

## Global Constraints

- Ship a real pilot for one Ecuador restaurant in `America/Guayaquil`; store instants in UTC and convert only at I/O boundaries.
- Keep a NestJS/Next.js modular monolith. Railway has separate web, API, and worker deployables, all sourced from this repository.
- UI and customer-facing copy are Spanish; code identifiers, schema names, tests, and technical documentation are English.
- Pilot scope: internal agenda, public booking form, WhatsApp bot with human handoff, Google Calendar outbound mirror, own CRM as source of truth, HubSpot outbound mirror, and `ADMIN`/`STAFF` roles.
- Explicitly exclude CalDAV, payments, waitlist, overbooking, and every inbound/bidirectional calendar or HubSpot sync from the pilot.
- Use Argon2id passwords, HttpOnly + Secure + SameSite cookies, tenant-scoped authorization, validated Twilio signatures, encrypted provider credentials, audit events, and rate limits.
- All active reservations must have a table. PostgreSQL, not process-local checks, must reject overlapping active table allocations.
- Do not commit this plan's implementation units until the repository's content-bound review receipt validates the staged content.

---

## Baseline and Preconditions

Baseline executed in this worktree on 2026-08-17 (Node `v22.17.0`, npm `10.9.2`):

| Command | Result | Evidence / consequence |
| --- | --- | --- |
| `npm ci` | PASS | Lockfile install completed; npm reported transitive deprecation warnings for `inflight`, `glob`, and `scmp`. |
| `npm run db:generate` | FAIL as a reliable workspace generation path | The script invokes `prisma generate` from `apps/api`; a subsequent API typecheck had 34 missing `@prisma/client` exports. `npx prisma generate --schema apps/api/prisma/schema.prisma` from repository root generated Prisma Client 6.19.3 in 118 ms and resolved them. |
| `npm run build:shared` | PASS | `@reservas/shared` compiled with `tsc -p tsconfig.json`. |
| `npm run typecheck` after root generation | PASS | API, web, and shared workspace typechecks passed. |
| `npm run test --workspace api -- --runInBand` | PASS | 1 suite, 1 test passed. |
| `npm run test:e2e --workspace api -- --runInBand` after root generation | FAIL | It booted but the externally-owned PostgreSQL instance is behind repository migrations: `P2022` reports missing `restaurants.reminderHoursBefore` and `restaurants.phone`; 2 of 4 tests failed. |
| `npm run build` before root generation | FAIL | API emitted the same 34 Prisma-client export errors; web compilation started. `npm run build --workspace web` later completed successfully. |
| `docker compose up -d` | BLOCKED for isolated e2e | Fixed names `reservas-postgres` and `reservas-redis` collide with healthy containers already owned outside this worktree on ports 5433/6379. Do not mutate or seed those shared containers. |

Task 1 must make the documented generation path deterministic, remove fixed Compose container names, and make e2e self-contained before any feature work is considered green.

## File and Module Map

| Area | Primary files | Responsibility |
| --- | --- | --- |
| Build/runtime | `package.json`, `docker-compose.yml`, `.github/workflows/ci.yml`, `apps/api/src/main.ts`, `apps/api/src/worker.ts` | Reproducible scripts, Railway process boundaries, validation, CI. |
| Shared contracts | `packages/shared/src/index.ts` | Cross-module enums, event envelope, DTO-safe discriminated results. |
| Persistence | `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/*` | Users, audit/outbox/provider records, safe booking constraints, separated call/message models. |
| Identity/security | `apps/api/src/auth/*`, `apps/api/src/common/*` | Session authentication, tenant role guards, secrets, rate limits, audits. |
| Reservations | `apps/api/src/reservations/*` | Sole application service, availability, alternatives, public/internal controllers. |
| Channels | `apps/api/src/channels/*` | WhatsApp workflow, human handoff, Twilio callbacks, later IVR/voice. |
| Durable work | `apps/api/src/outbox/*`, `apps/api/src/reminders/*` | Dispatcher, retries, DLQ, replay and scheduling. |
| Integrations | `apps/api/src/integrations/google/*`, `apps/api/src/integrations/hubspot/*` | Outbound-only idempotent mirrors. |
| Web | `apps/web/app/*`, `apps/web/lib/*` | Staff portal, live conversation panel, and public booking form. |

## Dependency Order

`1 → 2 → 3 → 4 → 5 → 6 → (7, 8) → 9 → 10 → (11, 12) → 13 → 14 → 15 → 16`.

Tasks 1–14 are the pilot. Tasks 15–16 are deliberately post-pilot and must not gate the staged pilot rollout.

### Task 1: Reproducible baseline, validated configuration, and Railway process entry points

**Files:**
- Modify: `package.json`, `package-lock.json`, `docker-compose.yml`, `.env.example`, `apps/api/.env.example`, `apps/api/package.json`, `apps/api/src/main.ts`, `apps/web/package.json`
- Create: `apps/api/src/config/env.validation.ts`, `apps/api/src/worker.ts`, `.github/workflows/ci.yml`, `apps/api/test/support/test-environment.ts`, `apps/web/vitest.config.ts`, `apps/web/playwright.config.ts`, `apps/web/test/setup.ts`
- Test: `apps/api/src/config/env.validation.spec.ts`, `apps/api/test/runtime.e2e-spec.ts`, `apps/web/test/smoke.test.tsx`

**Interfaces:**
- Produces `validateEnv(input: Record<string, string | undefined>): PilotEnv` and distinct commands `start:api` and `start:worker`.
- `PilotEnv` requires `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `PUBLIC_APP_URL`, `API_PUBLIC_URL`, and Twilio/Google/HubSpot variables only when their feature flag is enabled.

- [ ] **Step 1: Write failing configuration and process tests.** Assert that production rejects an HTTP URL for `PUBLIC_APP_URL`, a short session secret, missing encryption key, and an enabled integration without its credentials; assert the API entry point listens while the worker entry point registers BullMQ processors without opening an HTTP port.
- [ ] **Step 2: Run the focused tests and record the initial failure.** Run: `npm run test --workspace api -- env.validation.spec.ts runtime.e2e-spec.ts --runInBand`. Expected: FAIL because `PilotEnv`, validation, and `worker.ts` do not exist.
- [ ] **Step 3: Implement deterministic setup.** Change root `db:generate` to `prisma generate --schema apps/api/prisma/schema.prisma`, add root `lint`, remove `--fix` from API lint, remove `container_name` from Compose, add a health-waited ephemeral test database service, and add `validateEnv`. Make `main.ts` call `validateEnv` before boot and make `worker.ts` build the same `AppModule` with no listener. Add Railway commands: web `npm run start --workspace web`, API `npm run start:api --workspace api`, worker `npm run start:worker --workspace api`.
- [ ] **Step 4: Establish web test commands before web feature tests.** Add `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, and `@playwright/test` to the web workspace; add `test` (`vitest run`) and `test:e2e` (`playwright test`) scripts, configs, and a smoke test. Regenerate only `package-lock.json` with `npm install --workspace web --save-dev ...`; CI installs Chromium with `npx playwright install --with-deps chromium`.
- [ ] **Step 5: Add CI as a single reproducible contract.** The workflow must run `npm ci`, root Prisma generation, `prisma migrate deploy` against the CI PostgreSQL service, `npm run lint`, `npm run typecheck`, API unit tests, API e2e tests, web unit/browser tests, and `npm run build`; it must never use `prisma migrate dev`.
- [ ] **Step 6: Verify the work unit.** Run: `npm ci; npm run db:generate; npm run build:shared; npm run lint; npm run typecheck; npm run test --workspace api -- --runInBand; npm run test:e2e --workspace api -- --runInBand; npm run test --workspace web; npm run test:e2e --workspace web; npm run build`. Expected: all commands exit 0 with an isolated Compose project. Runtime evidence: start `npm run start:api --workspace api` and `npm run start:worker --workspace api`; `/api/health` responds and the worker logs its processor registration.
- [ ] **Step 7: Preserve the rollback boundary.** Revert only the listed runtime/CI files to restore the prior local-only startup; do not alter migrations or domain modules. Do not commit before receipt validation.

### Task 2: Persist pilot identities, security records, and shared contracts

**Files:**
- Modify: `apps/api/prisma/schema.prisma`, `packages/shared/src/index.ts`
- Create: `apps/api/prisma/migrations/<timestamp>_pilot_identity_and_events/migration.sql`, `apps/api/src/prisma/prisma-types.ts`
- Test: `apps/api/test/prisma-schema.spec.ts`, `packages/shared/src/index.spec.ts`

**Interfaces:**
- Produces Prisma models `User`, `TenantMembership`, `AuditEvent`, `ProviderEvent`, `ExternalSyncRecord`, `CallSession`, and `CallEvent`.
- Produces exact shared types:

```ts
export type UserRole = 'ADMIN' | 'STAFF';
export type ConversationAutomationState = 'BOT_ACTIVE' | 'HUMAN_HANDOFF' | 'CLOSED';
export interface ProviderEvent { provider: string; externalId: string; eventType: string; receivedAt: string; payload: unknown; }
export interface CallSession { id: string; conversationId: string; providerCallId: string; consentedAt: string | null; outcome: string | null; }
export interface CallEvent { callSessionId: string; sequence: number; kind: string; payload: unknown; occurredAt: string; }
export interface AuditEvent { id: string; tenantId: string; actorUserId: string | null; action: string; targetType: string; targetId: string; metadata: unknown; occurredAt: string; }
export interface ExternalCrmContact { provider: 'HUBSPOT'; externalId: string; guestId: string; }
export interface ExternalSyncRecord { provider: string; aggregateType: string; aggregateId: string; externalId: string; version: number; }
export interface OutboxEvent { eventId: string; tenantId: string; aggregateType: string; aggregateId: string; eventType: string; occurredAt: string; version: number; payload: unknown; }
```

- [ ] **Step 1: Write failing schema/contract tests.** Test enum values, `TenantMembership @@unique([tenantId, userId])`, `ProviderEvent @@unique([provider, externalId, eventType])`, and the absence of the old shared `Message.providerSid` uniqueness assumption for calls.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- prisma-schema.spec.ts --runInBand; npm run test --workspace @reservas/shared -- index.spec.ts --runInBand`. Expected: FAIL because the models and types are absent.
- [ ] **Step 3: Implement an additive migration and contracts.** Add `UserRole` and `ConversationAutomationState`; store message provider identifiers only on message events, calls in `CallSession`/`CallEvent`, and provider payloads in `ProviderEvent`. Add encrypted credential fields plus key version to `Integration`, and replace legacy outbox columns with the exact `OutboxEvent` envelope. Keep foreign keys tenant-scoped and indexes for dispatcher queries.
- [ ] **Step 4: Verify migration and generated types.** Run: `npm run db:generate; npm run prisma:deploy --workspace api; npm run typecheck`. Expected: generated client exports every new enum/model and all commands pass. Runtime evidence: query `ProviderEvent` twice with the same triple and observe the second insert violates the unique constraint.
- [ ] **Step 5: Preserve the rollback boundary.** Roll back this one migration and shared type export together before any subsequent task depends on them; no application behavior is removed independently.

### Task 3: Cookie sessions, role authorization, tenant isolation, and audit trail

**Files:**
- Create: `apps/api/src/auth/auth.module.ts`, `apps/api/src/auth/auth.service.ts`, `apps/api/src/auth/auth.controller.ts`, `apps/api/src/auth/session.guard.ts`, `apps/api/src/auth/tenant-role.guard.ts`, `apps/api/src/auth/dto/*.ts`, `apps/api/src/audit/audit.service.ts`
- Modify: `apps/api/src/app.module.ts`, existing internal controllers under `apps/api/src/{reservations,restaurants,guests,channels,integrations}/`
- Test: `apps/api/src/auth/auth.service.spec.ts`, `apps/api/test/auth-tenant-isolation.e2e-spec.ts`

**Interfaces:**

```ts
interface SessionPrincipal { userId: string; tenantId: string; role: UserRole; }
requireTenantRole(...roles: UserRole[]): MethodDecorator;
class AuthService {
  register(input: { email: string; password: string; tenantName: string }): Promise<SessionPrincipal>;
  login(email: string, password: string): Promise<SessionPrincipal>;
  logout(sessionId: string): Promise<void>;
}
```

- [ ] **Step 1: Write failing unit and e2e tests.** Cover Argon2id hash verification, a `STAFF` denied an `ADMIN` settings mutation, a cookie-less request returning 401, and a valid tenant-A staff cookie receiving 404/403 for tenant-B reservation, guest, and conversation routes. Assert audit rows for login, role denial, reservation mutation, and credential access.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- auth.service.spec.ts --runInBand; npm run test:e2e --workspace api -- auth-tenant-isolation.e2e-spec.ts --runInBand`. Expected: FAIL because internal routes trust URL tenant IDs.
- [ ] **Step 3: Implement sessions and guards.** Use Argon2id (`argon2id`) and opaque server-side session IDs signed with `SESSION_SECRET`; issue `HttpOnly; Secure; SameSite=Lax; Path=/` cookies. Resolve the membership from the authenticated user, compare it to route tenant IDs, inject `SessionPrincipal`, and replace every internal controller's untrusted tenant parameter with the principal's tenant scope. Write immutable `AuditEvent` records from service boundaries.
- [ ] **Step 4: Verify security behavior.** Run focused tests, then `npm run typecheck`. Runtime evidence: `curl -i` to a protected route shows `Set-Cookie` attributes and a cross-tenant cookie cannot read the target resource.
- [ ] **Step 5: Preserve the rollback boundary.** Roll back the auth/audit modules and controller guard decorators as one unit; leave schema records inert rather than deleting audit history.

### Task 4: Reservation data integrity and a single application service

**Files:**
- Modify: `apps/api/prisma/schema.prisma`, `apps/api/src/reservations/reservations.service.ts`, `apps/api/src/reservations/*.controller.ts`, `apps/api/src/reminders/reminders.service.ts`
- Create: `apps/api/prisma/migrations/<timestamp>_reservation_exclusion/migration.sql`, `apps/api/prisma/scripts/backfill-active-reservation-tables.ts`, `apps/api/src/reservations/reservation-application.service.ts`, `apps/api/src/reservations/reservation-policy.service.ts`, `apps/api/src/reservations/reservation.types.ts`
- Test: `apps/api/src/reservations/reservation-application.service.spec.ts`, `apps/api/test/reservation-concurrency.e2e-spec.ts`

**Interfaces:**

```ts
type ReservationCommand = { tenantId: string; restaurantId: string; guest: { name: string; phone: string; email?: string }; startsAtLocal: string; partySize: number; channel: Channel; idempotencyKey?: string };
type ReservationResult = { kind: 'reserved'; reservationId: string; tableId: string } | { kind: 'alternatives'; slots: AvailableSlot[] };
class ReservationApplicationService {
  create(command: ReservationCommand): Promise<ReservationResult>;
  confirm(input: { tenantId: string; restaurantId: string; reservationId: string }): Promise<void>;
  cancel(input: { tenantId: string; restaurantId: string; reservationId: string; reason: string }): Promise<void>;
  reschedule(input: ReservationCommand & { reservationId: string }): Promise<ReservationResult>;
}
```

- [ ] **Step 1: Write failing policy and concurrency tests.** Cover `America/Guayaquil` local input to UTC, past/lead-time/opening-hours/capacity rejection, alternatives ordered by earliest valid slot, a reschedule replacing its reminder, and two concurrent creates for one table/time where exactly one succeeds.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- reservation-application.service.spec.ts --runInBand; npm run test:e2e --workspace api -- reservation-concurrency.e2e-spec.ts --runInBand`. Expected: FAIL because logic is split across controllers and app-level conflict checks.
- [ ] **Step 3: Enforce the database invariant.** Enable `btree_gist`; backfill active legacy reservations in chronological order to the smallest adequate free table and make the script exit non-zero with unresolved IDs if any cannot be placed. Only then add `CHECK (status NOT IN ('REQUESTED','CONFIRMED') OR table_id IS NOT NULL)` and an active-only `EXCLUDE USING gist (table_id WITH =, tstzrange(starts_at, starts_at + duration_minutes * interval '1 minute', '[)') WITH &&)` constraint.
- [ ] **Step 4: Implement the sole mutation path.** In one Prisma transaction, lock candidate tables, apply policy validation, allocate the smallest valid table, insert/update the reservation, cancel/recreate its reminder job on reschedule, write audit/outbox records, and translate exclusion violations to alternatives rather than a duplicate booking. Make internal, public, WhatsApp, IVR, and AI callers use this service only.
- [ ] **Step 5: Verify on real PostgreSQL.** Run migration plus both focused tests, then `npm run typecheck`. Runtime evidence: execute the concurrent e2e test against the Compose PostgreSQL database and query that every active reservation has a non-null `tableId`.
- [ ] **Step 6: Preserve the rollback boundary.** Roll back the service/controller replacement only with its exclusion migration. Never drop the constraint while a channel can create reservations through an old path.

### Task 5: Restaurant policy settings and protected internal agenda

**Files:**
- Modify: `apps/api/src/restaurants/*`, `apps/api/src/reservations/*.controller.ts`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/page.tsx`, `apps/web/lib/{api.ts,types.ts}`
- Create: `apps/api/src/restaurants/dto/update-reservation-policy.dto.ts`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/settings/page.tsx`
- Test: `apps/api/test/restaurant-policy.e2e-spec.ts`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/settings/page.test.tsx`

**Interfaces:** `PATCH /api/tenants/:tenantId/restaurants/:restaurantId/reservation-policy` accepts `{ timezone, defaultDurationMinutes, minimumLeadMinutes, maxPartySize, openingHours, reminderHoursBefore }`; `ADMIN` writes it and `STAFF` reads the agenda.

- [ ] **Step 1: Write failing API/UI tests.** Verify settings mutate only as `ADMIN`, changes affect availability in every channel, and the staff agenda renders UTC reservations in the restaurant timezone.
- [ ] **Step 2: Run focused tests.** Run: `npm run test:e2e --workspace api -- restaurant-policy.e2e-spec.ts --runInBand; npm run test --workspace web -- settings/page.test.tsx --runInBand`. Expected: FAIL because policy is not a guarded explicit resource.
- [ ] **Step 3: Implement settings through the policy service.** Persist lead time and maximum group size, validate opening-hour intervals, route agenda reads through the authenticated tenant guard, and use `Intl.DateTimeFormat` with the persisted timezone in the UI. Do not add browser-only booking rules that diverge from Task 4.
- [ ] **Step 4: Verify.** Run focused tests and `npm run typecheck`. Runtime evidence: log in as STAFF and confirm the settings save control is unavailable while the agenda remains usable.
- [ ] **Step 5: Preserve the rollback boundary.** Revert only settings route/page and policy fields; the Task 4 service continues using its existing defaults.

### Task 6: Public restaurant discovery, availability, idempotent booking API, and abuse controls

**Files:**
- Create: `apps/api/src/public-booking/public-booking.module.ts`, `apps/api/src/public-booking/public-booking.controller.ts`, `apps/api/src/public-booking/public-booking.service.ts`, `apps/api/src/common/idempotency.service.ts`, `apps/api/src/common/rate-limit.guard.ts`, `apps/api/src/public-booking/dto/create-public-reservation.dto.ts`
- Modify: `apps/api/src/app.module.ts`, `apps/api/prisma/schema.prisma`
- Test: `apps/api/test/public-booking.e2e-spec.ts`, `apps/api/test/public-booking-abuse.e2e-spec.ts`

**Interfaces:**

```http
GET  /api/public/restaurants/:bookingSlug
GET  /api/public/restaurants/:bookingSlug/availability?date=YYYY-MM-DD&partySize=2
POST /api/public/restaurants/:bookingSlug/reservations
Idempotency-Key: <UUID>
```

`POST` body is `{ name, phone, email?, startsAtLocal, partySize }`; success is `201 { reservationId, status, startsAt }`, a duplicate key returns the original response, and unavailable requests return `409 { code: 'NO_AVAILABILITY', alternatives }`.

- [ ] **Step 1: Write failing public API tests.** Cover no internal data leakage, real availability only, same key/body replay, same key/different body conflict, per-IP rate limit 429, and all Task 4 policy failures.
- [ ] **Step 2: Run focused tests.** Run: `npm run test:e2e --workspace api -- public-booking.e2e-spec.ts public-booking-abuse.e2e-spec.ts --runInBand`. Expected: FAIL because no unauthenticated public boundary exists.
- [ ] **Step 3: Implement the boundary.** Add an opaque unique `bookingSlug`, Redis-backed IP and slug limits with an in-memory development fallback, durable idempotency records keyed by booking scope/key/request hash, and call `ReservationApplicationService.create`. Return no tenant IDs, guest notes, table IDs, or credentials.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: issue the same `curl` POST twice with one key and confirm identical reservation ID; exceed the configured per-minute limit and receive 429.
- [ ] **Step 5: Preserve the rollback boundary.** Remove only public module/slug/idempotency records; internal reservation APIs remain protected and unchanged.

### Task 7: Public Spanish booking experience

**Files:**
- Create: `apps/web/app/reservar/[bookingSlug]/page.tsx`, `apps/web/app/reservar/[bookingSlug]/booking-form.tsx`, `apps/web/lib/public-booking.ts`
- Modify: `apps/web/lib/api.ts`, `apps/web/app/globals.css`
- Test: `apps/web/app/reservar/[bookingSlug]/booking-form.test.tsx`, `apps/web/e2e/public-booking.spec.ts`

**Interfaces:** `PublicBookingClient.getRestaurant(slug)`, `.getAvailability(slug, date, partySize)`, and `.createReservation(slug, input, idempotencyKey)` map exactly to Task 6 and preserve a generated UUID across retry of the same submission.

- [ ] **Step 1: Write failing component/browser tests.** Assert Spanish labels/errors, unavailable alternatives, submit disabling, retry with the same idempotency key, and success copy containing local Ecuador date/time.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace web -- booking-form.test.tsx --runInBand; npm run test:e2e --workspace web -- public-booking.spec.ts`. Expected: FAIL because the route/client do not exist.
- [ ] **Step 3: Implement a server-rendered public page plus accessible client form.** Fetch only Task 6's public restaurant projection, collect name/phone/email/party/date/time, refresh availability before submit, render alternatives, and keep the entered values after recoverable errors. Never expose internal staff routes or secrets to the browser.
- [ ] **Step 4: Verify.** Run focused tests and `npm run build --workspace web`. Runtime evidence: complete one reservation in the browser and verify it appears in the protected agenda.
- [ ] **Step 5: Preserve the rollback boundary.** Revert the `/reservar` route and public client only; API booking remains available for WhatsApp and future channels.

### Task 8: WhatsApp bot, human handoff, delivery callbacks, and live staff updates

**Files:**
- Modify: `apps/api/src/channels/{channels.service.ts,chatbot.service.ts,twilio-webhooks.controller.ts,channels.module.ts}`, `apps/api/prisma/schema.prisma`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/conversaciones/page.tsx`
- Create: `apps/api/src/channels/twilio-signature.guard.ts`, `apps/api/src/channels/conversation-realtime.gateway.ts`, `apps/api/src/channels/dto/twilio-status.dto.ts`
- Test: `apps/api/src/channels/chatbot.service.spec.ts`, `apps/api/test/whatsapp-webhook.e2e-spec.ts`, `apps/api/test/twilio-forgery.e2e-spec.ts`

**Interfaces:** incoming messages use `ConversationAutomationState`; accepted states are `BOT_ACTIVE`, `HUMAN_HANDOFF`, `CLOSED`. `POST /api/channels/twilio/messages` and `/status` validate Twilio's signature against the exact public URL. Delivery status is `QUEUED | SENT | DELIVERED | READ | FAILED` and a callback becomes one `ProviderEvent`.

- [ ] **Step 1: Write failing channel tests.** Cover forged signature rejection, duplicate Twilio callback idempotency, a bot that calls Task 4 availability before offering a slot, reserve/confirm/cancel, `HUMAN_HANDOFF` stopping automation, delivery transitions, and a WebSocket panel event scoped to the right tenant/restaurant.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- chatbot.service.spec.ts --runInBand; npm run test:e2e --workspace api -- whatsapp-webhook.e2e-spec.ts twilio-forgery.e2e-spec.ts --runInBand`. Expected: FAIL because callbacks are not signature-verified and bot state is unbounded JSON.
- [ ] **Step 3: Implement WhatsApp-only pilot flow.** Validate signature before parsing behavior, persist provider event first, make the bot call `ReservationApplicationService` for all mutations, emit Spanish availability-backed replies, accept an explicit staff handoff action, and publish redacted conversation updates after authorization. Keep SMS/voice endpoints isolated but not part of pilot rollout.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: use Twilio sandbox to reserve, confirm, cancel, then request a human; the staff conversation panel receives updates and bot messages stop after handoff.
- [ ] **Step 5: Preserve the rollback boundary.** Disable WhatsApp route/feature flag and realtime gateway together; durable conversations and provider events remain for audit.

### Task 9: Durable transactional outbox, worker dispatcher, DLQ, and staff replay

**Files:**
- Create: `apps/api/src/outbox/{outbox.module.ts,outbox.service.ts,outbox.dispatcher.ts,outbox.processor.ts,outbox.controller.ts}`, `apps/api/src/outbox/dto/replay-outbox-event.dto.ts`
- Modify: `apps/api/src/domain-events/domain-events.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/worker.ts`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/integraciones/page.tsx`
- Test: `apps/api/src/outbox/outbox.dispatcher.spec.ts`, `apps/api/test/outbox-replay.e2e-spec.ts`

**Interfaces:** `OutboxService.enqueue(tx, event: OutboxEvent): Promise<void>` writes in the same database transaction as the aggregate. Dispatcher claims pending events with `FOR UPDATE SKIP LOCKED`, increments attempts, deduplicates by `eventId`, uses bounded exponential backoff, and moves exhausted records to `DLQ`. `POST /api/.../outbox/:eventId/replay` is `ADMIN` only.

- [ ] **Step 1: Write failing dispatcher tests.** Test atomic reservation+outbox persistence, worker crash before acknowledgement, duplicate delivery, retry schedule, DLQ after configured attempts, and authorized replay returning an audited attempt.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- outbox.dispatcher.spec.ts --runInBand; npm run test:e2e --workspace api -- outbox-replay.e2e-spec.ts --runInBand`. Expected: FAIL because current event persistence is fire-and-forget.
- [ ] **Step 3: Implement transactional dispatch.** Replace `DomainEventsService.persist(...).catch(...)` with transaction-owned event writes; have only `worker.ts` dispatch integration and notification consumers. Expose failed/DLQ counts and replay action in the protected integrations panel.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: deliberately make a test consumer fail, observe retry metadata and DLQ, restore it, replay once, and observe exactly one completed side effect.
- [ ] **Step 5: Preserve the rollback boundary.** Stop the worker/replay route and leave events pending; never reintroduce fire-and-forget persistence.

### Task 10: Signed Google OAuth and outbound-only Calendar mirror

**Files:**
- Modify: `apps/api/src/integrations/{integrations.controller.ts,integrations.service.ts,integrations.module.ts}`, `apps/api/src/integrations/calendar/{calendar-adapter.factory.ts,calendar-sync.service.ts,calendar-sync.processor.ts,google-calendar.adapter.ts}`
- Create: `apps/api/src/integrations/google/{google-oauth-state.service.ts,google-calendar-mirror.consumer.ts}`, `apps/api/test/google-calendar.contract.spec.ts`
- Test: `apps/api/test/google-oauth-security.e2e-spec.ts`, `apps/api/test/google-outbound-idempotency.e2e-spec.ts`

**Interfaces:** `GoogleOAuthStateService.issue({ tenantId, restaurantId, userId }): string` and `.consume(state): Promise<OAuthContext>` use signed nonce, expiry, and single-use storage. `CalendarAdapter.upsertEvent` and `.deleteEvent` are the only Google operations; no `listEvents` or inbound webhook is enabled for pilot flow.

- [ ] **Step 1: Write failing security and adapter contract tests.** Cover expired, tampered, replayed, and cross-user OAuth state; exactly one active Google provider per restaurant; reservation create/update/cancel producing one idempotent mirror change; no inbound endpoint.
- [ ] **Step 2: Run focused tests.** Run: `npm run test:e2e --workspace api -- google-oauth-security.e2e-spec.ts google-outbound-idempotency.e2e-spec.ts --runInBand; npm run test --workspace api -- google-calendar.contract.spec.ts --runInBand`. Expected: FAIL because OAuth state is not durable/single-use and current sync is two-way.
- [ ] **Step 3: Implement outbound mirror semantics.** Encrypt OAuth token JSON using `CREDENTIAL_ENCRYPTION_KEY` with key version and authenticated encryption, consume state once, enqueue mirror events through Task 9, and persist `ExternalSyncRecord` for reservation/version/provider event IDs. Remove CalDAV UI/routes and inbound synchronization from pilot modules.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: connect a Google sandbox calendar, create/reschedule/cancel one reservation, and observe one matching external event updated/deleted without any inbound calendar processing.
- [ ] **Step 5: Preserve the rollback boundary.** Feature-flag the Google consumer off and disconnect credentials without touching reservation data or outbox history.

### Task 11: Outbound-only HubSpot mirror and own-CRM authority

**Files:**
- Create: `apps/api/src/integrations/hubspot/{hubspot.adapter.ts,hubspot.consumer.ts,hubspot.module.ts}`, `apps/api/src/integrations/hubspot/hubspot.types.ts`
- Modify: `apps/api/src/crm/crm.adapter.ts`, `apps/api/src/integrations/integrations.module.ts`, `apps/api/src/guests/*`, `apps/web/app/tenants/[tenantId]/restaurants/[restaurantId]/integraciones/page.tsx`
- Test: `apps/api/src/integrations/hubspot/hubspot.adapter.spec.ts`, `apps/api/test/hubspot-outbound.e2e-spec.ts`

**Interfaces:**

```ts
interface CrmAdapter {
  upsertGuest(input: { tenantId: string; guestId: string }): Promise<ExternalCrmContact>;
  recordReservationEvent(input: { tenantId: string; reservationId: string; eventType: string; version: number }): Promise<ExternalSyncRecord>;
}
```

- [ ] **Step 1: Write failing adapter/worker tests.** Cover encrypted private-app token retrieval, idempotent contact upsert by own guest ID, one reservation timeline note per event/version, retryable provider failure, visible error, replay, and no HubSpot webhook route.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- hubspot.adapter.spec.ts --runInBand; npm run test:e2e --workspace api -- hubspot-outbound.e2e-spec.ts --runInBand`. Expected: FAIL because no HubSpot adapter exists.
- [ ] **Step 3: Implement the adapter behind the existing CRM seam.** Keep `Guest` and `Reservation` authoritative, encrypt the private token, use external mappings for idempotency, enqueue `guest.upserted` and `reservation.*` only via Task 9, and render provider status/errors/replay history for ADMIN users.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: use HubSpot sandbox to create a guest and reservation; observe one contact and one reservation activity note, then replay the same event without a duplicate.
- [ ] **Step 5: Preserve the rollback boundary.** Disable the HubSpot consumer and delete only encrypted provider credentials/mappings if explicitly requested; never delete local CRM records.

### Task 12: Pilot release controls, operational evidence, and end-to-end acceptance

**Files:**
- Create: `docs/runbooks/pilot-rollout.md`, `docs/runbooks/backup-restore-drill.md`, `apps/api/test/pilot-acceptance.e2e-spec.ts`, `apps/api/test/security-regression.e2e-spec.ts`
- Modify: `.github/workflows/ci.yml`, `README.md`

**Interfaces:** release order is `staff → public web → WhatsApp → Google → HubSpot`. Health/readiness reports API, database, Redis, worker queue lag, DLQ count, and provider status without secrets.

- [ ] **Step 1: Write failing acceptance and security regression tests.** Include roles, tenant isolation, public form, WhatsApp reserve/confirm/cancel/handoff, forged Twilio request, OAuth replay, outbox dedupe/DLQ/replay, Google/HubSpot idempotency, reminder reschedule, and real PostgreSQL contention.
- [ ] **Step 2: Run the acceptance suite.** Run: `npm run test:e2e --workspace api -- pilot-acceptance.e2e-spec.ts security-regression.e2e-spec.ts --runInBand`. Expected: FAIL until Tasks 1–11 are complete.
- [ ] **Step 3: Write executable operational runbooks.** Include Railway variables/secrets, migrations before API release, worker scaling, Twilio sandbox validation, feature flags, alert thresholds, daily automated PostgreSQL backups, and an isolated restore drill with expected row-count/checksum comparison. Specify rollback order: disable newest provider feature flag, drain/replay/inspect DLQ, then roll back web before API only if the API remains backward-compatible.
- [ ] **Step 4: Verify staged runtime evidence.** Run full CI command from Task 1, restore a backup into an isolated database, and complete the staged rollout in order. Expected pilot acceptance: zero duplicate/out-of-capacity bookings; public web and WhatsApp complete reserve/confirm/cancel; every provider failure is visible and replayable.
- [ ] **Step 5: Preserve the rollback boundary.** Documentation, acceptance suites, and deployment configuration can be rolled back without changing live reservation records; record the restore-drill result before release approval.

## Post-Pilot Tasks (Not Pilot Release Gates)

### Task 13: Deterministic IVR over the same reservation application service

**Files:**
- Modify: `apps/api/src/channels/{twilio-webhooks.controller.ts,channels.service.ts,twiml.ts}`, `apps/api/src/reminders/*`
- Create: `apps/api/src/channels/ivr/ivr-session.service.ts`, `apps/api/src/channels/ivr/ivr-flow.service.ts`
- Test: `apps/api/src/channels/ivr/ivr-flow.service.spec.ts`, `apps/api/test/ivr.e2e-spec.ts`

**Interfaces:** `IvrFlowService.advance(sessionId: string, digits: string): Promise<{ twiml: string; terminal: boolean }>` supports availability, reserve, confirm, cancel, and handoff, and calls `ReservationApplicationService` for all mutations.

- [ ] **Step 1: Write failing IVR tests.** Cover every menu branch, local-time readback, invalid digits, unavailable alternatives, confirmation/cancel, staff transfer, and Session/CallEvent persistence.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- ivr-flow.service.spec.ts --runInBand; npm run test:e2e --workspace api -- ivr.e2e-spec.ts --runInBand`. Expected: FAIL because current IVR does not collect deterministic reservation details.
- [ ] **Step 3: Implement bounded digit flows.** Persist state in `CallSession`, speak the confirmed date/time/party/table outcome, route transfer to reception when requested or unsupported, verify Twilio signatures, and never create a reservation outside Task 4.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: execute a Twilio voice sandbox call through reserve/confirm/cancel and inspect ordered `CallEvent` rows.
- [ ] **Step 5: Preserve the rollback boundary.** Disable the IVR feature flag and preserve call/audit records; WhatsApp and public web remain unaffected.

### Task 14: AI voice tools, consented transcripts, and cost/quality gates

**Files:**
- Modify: `apps/api/src/channels/{voice-ai.service.ts,twilio-webhooks.controller.ts,channels.module.ts}`
- Create: `apps/api/src/channels/voice-ai/{voice-tools.service.ts,voice-session.service.ts,realtime-policy.service.ts,voice-metrics.service.ts}`
- Test: `apps/api/src/channels/voice-ai/voice-tools.service.spec.ts`, `apps/api/test/voice-ai-security.e2e-spec.ts`

**Interfaces:**

```ts
interface VoiceReservationTools {
  checkAvailability(input: { restaurantId: string; date: string; partySize: number }): Promise<AvailableSlot[]>;
  createReservation(input: ReservationCommand): Promise<ReservationResult>;
  rescheduleReservation(input: ReservationCommand & { reservationId: string }): Promise<ReservationResult>;
  confirmReservation(input: { tenantId: string; restaurantId: string; reservationId: string }): Promise<void>;
  cancelReservation(input: { tenantId: string; restaurantId: string; reservationId: string; reason: string }): Promise<void>;
}
```

- [ ] **Step 1: Write failing tool/security tests.** Assert no tool bypasses Task 4, Media Streams reject forged/expired stream tokens and rate-limit sessions, consent precedes transcript persistence, tool calls are sequenced in `CallEvent`, and budget/low-confidence triggers IVR or human fallback.
- [ ] **Step 2: Run focused tests.** Run: `npm run test --workspace api -- voice-tools.service.spec.ts --runInBand; npm run test:e2e --workspace api -- voice-ai-security.e2e-spec.ts --runInBand`. Expected: FAIL because Media Streams are currently attached without pilot-grade session controls.
- [ ] **Step 3: Implement guarded voice orchestration.** Issue short-lived signed stream tokens after Twilio validation, enforce per-call/IP limits, require Spanish consent message, persist transcript/tool-call/outcome to `CallSession`/`CallEvent`, require confirmation readback before mutation completion, and fall back to deterministic IVR/human transfer on unavailable AI, timeout, policy refusal, or cost threshold.
- [ ] **Step 4: Verify.** Run focused tests. Runtime evidence: a controlled Realtime session produces consent, transcript, tool events, confirmed reservation readback, and metrics for latency, tool errors, handoffs, minutes, and estimated cost.
- [ ] **Step 5: Preserve the rollback boundary.** Turn off AI voice flag and revoke stream-token issuance; IVR remains the operational fallback and persisted consent/audit data remains intact.

## Work-Unit and Review Rules

- Keep each numbered task below 400 authored changed lines where practical. If a task's measured diff exceeds 400, split it at its declared interface boundary into a chained review slice; retain tests with the behavior.
- Each task is an independently reviewable work unit with the focused test command, runtime evidence, and rollback boundary stated above.
- Before any commit, run the repository's native receipt validation against the intended content. This plan authorizes no commit, push, PR, or release.
- The implementation executor must run `git diff --stat` after each task and report the exact test/runtime results in the review evidence.

## Coverage Self-Review

| Binding requirement | Tasks |
| --- | --- |
| Baseline, CI, Railway web/API/workers, validated env | 1, 12 |
| Users, roles, sessions, tenant guard, audit, encrypted secrets | 2, 3 |
| Timezones, exclusion constraint, transaction/assignment, alternatives, policy, reminders, call/message separation | 2, 4, 5 |
| Public booking and anti-abuse | 6, 7 |
| WhatsApp, handoff, delivery callbacks, realtime, Twilio security | 8 |
| Transactional outbox, retries, dedupe, DLQ, replay | 9 |
| Google outbound-only and OAuth replay protection | 10 |
| HubSpot outbound-only CRM mirror | 11 |
| Acceptance, staged rollout, backups/restore | 12 |
| IVR and AI voice after pilot | 13, 14 |

Placeholder scan completed: this plan contains no unresolved implementation placeholders. Contract names in later tasks are introduced in Tasks 1, 2, or 4 before use.
