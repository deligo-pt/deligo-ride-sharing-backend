-- Part 14 — Ride Matching & Dispatch System
-- Adds dispatch sessions/attempts/history/outbox and evolves the existing RideOffer lifecycle
-- without creating a second offer table or assignment authority.

CREATE TYPE "DispatchSessionStatus" AS ENUM (
  'PENDING',
  'SEARCHING',
  'OFFER_SENT',
  'WAITING_FOR_RESPONSE',
  'ASSIGNED',
  'REASSIGNING',
  'NO_DRIVER_FOUND',
  'CANCELLED',
  'FAILED'
);

CREATE TYPE "DispatchAttemptStatus" AS ENUM (
  'PENDING',
  'SENT',
  'ACCEPTED',
  'REJECTED',
  'TIMED_OUT',
  'WITHDRAWN',
  'FAILED'
);

CREATE TYPE "DispatchEventStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

CREATE TYPE "DispatchEventType" AS ENUM (
  'DISPATCH_STARTED',
  'DRIVER_OFFER_CREATED',
  'DRIVER_OFFER_SENT',
  'DRIVER_OFFER_ACCEPTED',
  'DRIVER_OFFER_REJECTED',
  'DRIVER_OFFER_EXPIRED',
  'DRIVER_OFFER_WITHDRAWN',
  'DISPATCH_FAILED',
  'DISPATCH_RESTARTED',
  'DRIVER_ELIGIBILITY_CHANGED',
  'DRIVER_AVAILABILITY_CHANGED'
);

CREATE TYPE "OfferDeliveryStatus" AS ENUM (
  'PERSISTED',
  'DELIVERY_ATTEMPTED',
  'DELIVERED',
  'ACKNOWLEDGED',
  'DELIVERY_FAILED'
);

CREATE TABLE "dispatch_sessions" (
  "id" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "status" "DispatchSessionStatus" NOT NULL DEFAULT 'PENDING',
  "searchRound" INTEGER NOT NULL DEFAULT 0,
  "currentRadiusKm" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "failureReason" TEXT,
  "lastActionAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextActionAt" TIMESTAMP(3),
  "leaseExpiresAt" TIMESTAMP(3),
  "correlationId" TEXT,
  "restartedFromSessionId" TEXT,
  "metadata" JSONB,
  "previousDriverProfileId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dispatch_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dispatch_attempts" (
  "id" TEXT NOT NULL,
  "dispatchSessionId" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "driverProfileId" TEXT NOT NULL,
  "offerId" TEXT,
  "status" "DispatchAttemptStatus" NOT NULL DEFAULT 'PENDING',
  "searchRound" INTEGER NOT NULL DEFAULT 1,
  "distanceKm" DOUBLE PRECISION,
  "sentAt" TIMESTAMP(3),
  "respondedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "rejectionReason" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dispatch_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dispatch_history" (
  "id" TEXT NOT NULL,
  "dispatchSessionId" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "attemptId" TEXT,
  "offerId" TEXT,
  "action" TEXT NOT NULL,
  "fromStatus" TEXT,
  "toStatus" TEXT,
  "actorId" TEXT,
  "actorRole" TEXT,
  "reason" TEXT,
  "metadata" JSONB,
  "correlationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dispatch_history_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dispatch_event_outbox" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "eventType" "DispatchEventType" NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "rideId" TEXT,
  "sessionId" TEXT,
  "offerId" TEXT,
  "driverProfileId" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "correlationId" TEXT,
  "status" "DispatchEventStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedUntil" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dispatch_event_outbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "domain_event_inbox" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "consumer" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "domain_event_inbox_pkey" PRIMARY KEY ("id")
);

-- Evolve the existing offer lifecycle. Legacy ACTIVE rows are migrated to SENT, not duplicated.
ALTER TYPE "RideOfferStatus" RENAME TO "RideOfferStatus_old";
CREATE TYPE "RideOfferStatus" AS ENUM (
  'PENDING',
  'SENT',
  'ACCEPTED',
  'REJECTED',
  'TIMED_OUT',
  'WITHDRAWN',
  'FAILED'
);
ALTER TABLE "ride_offers" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "ride_offers"
  ALTER COLUMN "status" TYPE "RideOfferStatus"
  USING (
    CASE
      WHEN "status"::text = 'ACTIVE' THEN 'SENT'
      ELSE "status"::text
    END
  )::"RideOfferStatus";
ALTER TABLE "ride_offers" ALTER COLUMN "status" SET DEFAULT 'PENDING';
DROP TYPE "RideOfferStatus_old";

ALTER TABLE "ride_offers"
  ADD COLUMN "dispatchSessionId" TEXT,
  ADD COLUMN "deliveryStatus" "OfferDeliveryStatus" NOT NULL DEFAULT 'PERSISTED',
  ADD COLUMN "sentAt" TIMESTAMP(3),
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "respondedAt" TIMESTAMP(3),
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "deliveryAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "deliveredAt" TIMESTAMP(3),
  ADD COLUMN "acknowledgedAt" TIMESTAMP(3),
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- The DEFAULT above only backfills existing rows. Prisma's `@updatedAt` is client-side and the
-- schema declares no database default, so drop it (otherwise `migrate diff` reports drift).
ALTER TABLE "ride_offers" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- Multi-worker outbox claim lease: a row is claimed by one worker at a time.
ALTER TABLE "ride_event_outbox" ADD COLUMN "lockedUntil" TIMESTAMP(3);

-- Foreign keys.
ALTER TABLE "dispatch_sessions"
  ADD CONSTRAINT "dispatch_sessions_rideId_fkey"
  FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dispatch_sessions"
  ADD CONSTRAINT "dispatch_sessions_previousDriverProfileId_fkey"
  FOREIGN KEY ("previousDriverProfileId") REFERENCES "driver_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "dispatch_attempts"
  ADD CONSTRAINT "dispatch_attempts_dispatchSessionId_fkey"
  FOREIGN KEY ("dispatchSessionId") REFERENCES "dispatch_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dispatch_attempts"
  ADD CONSTRAINT "dispatch_attempts_rideId_fkey"
  FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "dispatch_attempts"
  ADD CONSTRAINT "dispatch_attempts_driverProfileId_fkey"
  FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispatch_attempts"
  ADD CONSTRAINT "dispatch_attempts_offerId_fkey"
  FOREIGN KEY ("offerId") REFERENCES "ride_offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "dispatch_history"
  ADD CONSTRAINT "dispatch_history_dispatchSessionId_fkey"
  FOREIGN KEY ("dispatchSessionId") REFERENCES "dispatch_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ride_offers"
  ADD CONSTRAINT "ride_offers_dispatchSessionId_fkey"
  FOREIGN KEY ("dispatchSessionId") REFERENCES "dispatch_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Uniqueness / indexes.
CREATE UNIQUE INDEX "dispatch_sessions_one_active_per_ride"
  ON "dispatch_sessions"("rideId")
  WHERE "status" IN ('PENDING', 'SEARCHING', 'OFFER_SENT', 'WAITING_FOR_RESPONSE', 'REASSIGNING');

CREATE UNIQUE INDEX "dispatch_attempts_dispatchSessionId_driverProfileId_key"
  ON "dispatch_attempts"("dispatchSessionId", "driverProfileId");
CREATE INDEX "dispatch_attempts_offerId_idx" ON "dispatch_attempts"("offerId");
CREATE INDEX "dispatch_sessions_rideId_status_idx" ON "dispatch_sessions"("rideId", "status");
CREATE INDEX "dispatch_sessions_status_nextActionAt_idx" ON "dispatch_sessions"("status", "nextActionAt");
CREATE INDEX "dispatch_sessions_status_updatedAt_idx" ON "dispatch_sessions"("status", "updatedAt");
CREATE INDEX "dispatch_attempts_rideId_createdAt_idx" ON "dispatch_attempts"("rideId", "createdAt");
CREATE INDEX "dispatch_attempts_driverProfileId_status_idx" ON "dispatch_attempts"("driverProfileId", "status");
CREATE INDEX "dispatch_attempts_status_expiresAt_idx" ON "dispatch_attempts"("status", "expiresAt");
CREATE INDEX "dispatch_history_dispatchSessionId_createdAt_idx" ON "dispatch_history"("dispatchSessionId", "createdAt");
CREATE INDEX "dispatch_history_rideId_createdAt_idx" ON "dispatch_history"("rideId", "createdAt");
CREATE INDEX "dispatch_history_offerId_idx" ON "dispatch_history"("offerId");
CREATE UNIQUE INDEX "dispatch_event_outbox_eventId_key" ON "dispatch_event_outbox"("eventId");
CREATE UNIQUE INDEX "dispatch_event_outbox_idempotencyKey_key" ON "dispatch_event_outbox"("idempotencyKey");
CREATE INDEX "dispatch_event_outbox_status_availableAt_idx" ON "dispatch_event_outbox"("status", "availableAt");
CREATE INDEX "dispatch_event_outbox_rideId_eventType_idx" ON "dispatch_event_outbox"("rideId", "eventType");
CREATE INDEX "dispatch_event_outbox_sessionId_idx" ON "dispatch_event_outbox"("sessionId");
CREATE INDEX "dispatch_event_outbox_driverProfileId_idx" ON "dispatch_event_outbox"("driverProfileId");
CREATE UNIQUE INDEX "domain_event_inbox_eventId_consumer_key" ON "domain_event_inbox"("eventId", "consumer");
CREATE INDEX "domain_event_inbox_processedAt_idx" ON "domain_event_inbox"("processedAt");
CREATE INDEX "ride_offers_driverProfileId_status_expiresAt_idx" ON "ride_offers"("driverProfileId", "status", "expiresAt");
-- Superseded by the composite index above (same leading column); the schema no longer declares it.
DROP INDEX "ride_offers_driverProfileId_idx";
CREATE INDEX "ride_offers_status_expiresAt_idx" ON "ride_offers"("status", "expiresAt");
CREATE INDEX "ride_offers_dispatchSessionId_idx" ON "ride_offers"("dispatchSessionId");

-- Backfill expiry for any legacy live offers so they remain usable only for the configured default
-- window (20 seconds per Part 14 business decision defaults; operators can migrate before deploying).
UPDATE "ride_offers"
SET "expiresAt" = "offeredAt" + INTERVAL '20 seconds'
WHERE "status" = 'SENT' AND "expiresAt" IS NULL;
