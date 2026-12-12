-- Part 13 — Ride Management: database foundation.
-- Additive and forward-only. Existing rows are preserved; the new rideReference is backfilled
-- before it becomes required. One implicit transaction.

-- ============================================================================================
-- 1. New enums
-- ============================================================================================
CREATE TYPE "RideActionSource" AS ENUM ('CUSTOMER_APP', 'DRIVER_APP', 'ADMIN_API', 'DISPATCH', 'SCHEDULER', 'SYSTEM', 'API');
CREATE TYPE "RideAssignmentStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'ACTIVE', 'REASSIGNED', 'RELEASED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "RideEventType" AS ENUM ('RIDE_REQUESTED', 'RIDE_SEARCH_STARTED', 'RIDE_DRIVER_ASSIGNED', 'RIDE_DRIVER_REASSIGNED', 'RIDE_DRIVER_ARRIVING', 'RIDE_DRIVER_ARRIVED', 'RIDE_STARTED', 'RIDE_COMPLETED', 'RIDE_CANCELLED', 'RIDE_NO_DRIVER_FOUND', 'RIDE_EXPIRED');
CREATE TYPE "RideEventStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- Canonical Part 13 statuses. SCHEDULED, ACCEPTED and EMERGENCY are kept from the pre-Part-13
-- enum: PostgreSQL cannot drop an enum value without rebuilding the type, and the scheduled,
-- legacy and safety flows still reference them.
ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'SEARCHING';
ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'DRIVER_ASSIGNED';
ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'DRIVER_ARRIVING';
ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'NO_DRIVER_FOUND';
ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';

-- ============================================================================================
-- 2. Ride columns
-- ============================================================================================
ALTER TABLE "rides" ADD COLUMN     "rideReference" TEXT,
ADD COLUMN     "rideType" TEXT DEFAULT 'STANDARD',
ADD COLUMN     "passengerCount" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "customerInstructions" TEXT,
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paymentMethodReference" TEXT,
ADD COLUMN     "currency" TEXT NOT NULL DEFAULT 'EUR',
ADD COLUMN     "operatorId" TEXT,
ADD COLUMN     "vehicleId" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "searchStartedAt" TIMESTAMP(3),
ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "driverArrivingAt" TIMESTAMP(3),
ADD COLUMN     "noDriverFoundAt" TIMESTAMP(3),
ADD COLUMN     "expiredAt" TIMESTAMP(3),
ADD COLUMN     "finalFareBreakdown" JSONB,
ADD COLUMN     "ratingEligible" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cancelledById" TEXT,
ADD COLUMN     "cancelledByRole" "UserRole",
ADD COLUMN     "cancellationNote" TEXT,
ADD COLUMN     "cancellationFeeReference" TEXT;

-- ============================================================================================
-- 3. Backfill rideReference for existing rows, then make it required and unique
-- ============================================================================================
UPDATE "rides"
SET "rideReference" = 'RIDE-' || to_char("createdAt", 'YYYYMMDD') || '-' || upper(substr(replace("id", '-', ''), 1, 8))
WHERE "rideReference" IS NULL;

ALTER TABLE "rides" ALTER COLUMN "rideReference" SET NOT NULL;
CREATE UNIQUE INDEX "rides_rideReference_key" ON "rides"("rideReference");

-- Existing assignments: copy the Driver's live assignment snapshot onto the Ride so Operator
-- queries cover historical rides too. Vehicles are resolved through the assignment, never guessed.
UPDATE "rides" r
SET "operatorId" = a."tvdeOperatorId",
    "vehicleId" = a."vehicleId",
    "assignedAt" = COALESCE(r."assignedAt", r."acceptedAt")
FROM "driver_vehicle_assignments" a
WHERE r."driverProfileId" = a."driverProfileId"
  AND a."status" = 'ACTIVE'
  AND r."driverProfileId" IS NOT NULL
  AND r."operatorId" IS NULL;

-- ============================================================================================
-- 4. New tables
-- ============================================================================================
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorRole" "UserRole",
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "rideId" TEXT,
    "description" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ride_status_history" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "previousStatus" "RideStatus",
    "newStatus" "RideStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" "UserRole",
    "actionSource" "RideActionSource" NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ride_status_history_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ride_assignments" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "operatorId" TEXT,
    "status" "RideAssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "previousAssignmentId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ride_idempotency_records" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "responseSnapshot" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_idempotency_records_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ride_event_outbox" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "eventType" "RideEventType" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "RideEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_event_outbox_pkey" PRIMARY KEY ("id")
);

-- ============================================================================================
-- 5. Indexes
-- ============================================================================================
CREATE INDEX "audit_logs_actorId_createdAt_idx" ON "audit_logs"("actorId", "createdAt");
CREATE INDEX "audit_logs_resourceType_resourceId_createdAt_idx" ON "audit_logs"("resourceType", "resourceId", "createdAt");
CREATE INDEX "audit_logs_rideId_createdAt_idx" ON "audit_logs"("rideId", "createdAt");
CREATE INDEX "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt");

CREATE INDEX "ride_status_history_rideId_createdAt_idx" ON "ride_status_history"("rideId", "createdAt");
CREATE INDEX "ride_status_history_newStatus_createdAt_idx" ON "ride_status_history"("newStatus", "createdAt");
CREATE INDEX "ride_status_history_actorId_createdAt_idx" ON "ride_status_history"("actorId", "createdAt");

CREATE UNIQUE INDEX "ride_assignments_previousAssignmentId_key" ON "ride_assignments"("previousAssignmentId");
CREATE INDEX "ride_assignments_rideId_status_idx" ON "ride_assignments"("rideId", "status");
CREATE INDEX "ride_assignments_driverProfileId_status_idx" ON "ride_assignments"("driverProfileId", "status");
CREATE INDEX "ride_assignments_vehicleId_status_idx" ON "ride_assignments"("vehicleId", "status");
CREATE INDEX "ride_assignments_operatorId_status_idx" ON "ride_assignments"("operatorId", "status");

CREATE UNIQUE INDEX "ride_idempotency_records_rideId_key" ON "ride_idempotency_records"("rideId");
CREATE INDEX "ride_idempotency_records_expiresAt_idx" ON "ride_idempotency_records"("expiresAt");
CREATE UNIQUE INDEX "ride_idempotency_records_customerId_idempotencyKey_key" ON "ride_idempotency_records"("customerId", "idempotencyKey");

CREATE UNIQUE INDEX "ride_event_outbox_idempotencyKey_key" ON "ride_event_outbox"("idempotencyKey");
CREATE INDEX "ride_event_outbox_status_availableAt_idx" ON "ride_event_outbox"("status", "availableAt");
CREATE INDEX "ride_event_outbox_rideId_eventType_idx" ON "ride_event_outbox"("rideId", "eventType");

CREATE INDEX "rides_operatorId_status_idx" ON "rides"("operatorId", "status");
CREATE INDEX "rides_vehicleId_idx" ON "rides"("vehicleId");
CREATE INDEX "rides_customerId_createdAt_idx" ON "rides"("customerId", "createdAt");
CREATE INDEX "rides_driverProfileId_completedAt_idx" ON "rides"("driverProfileId", "completedAt");

-- ============================================================================================
-- 6. Foreign keys (historical actor IDs intentionally have no FK so audit rows survive deletion)
-- ============================================================================================
ALTER TABLE "rides" ADD CONSTRAINT "rides_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "rides" ADD CONSTRAINT "rides_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ride_status_history" ADD CONSTRAINT "ride_status_history_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_previousAssignmentId_fkey" FOREIGN KEY ("previousAssignmentId") REFERENCES "ride_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ride_idempotency_records" ADD CONSTRAINT "ride_idempotency_records_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ride_idempotency_records" ADD CONSTRAINT "ride_idempotency_records_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ride_event_outbox" ADD CONSTRAINT "ride_event_outbox_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================================
-- 7. Invariants that Prisma cannot express
-- ============================================================================================

-- A Driver is on at most one live Ride. Mirrors ACTIVE_DRIVER_RIDE_STATUSES in
-- src/modules/ride/ride.constant.ts. ACCEPTED and EMERGENCY are the legacy statuses.
DROP INDEX IF EXISTS "rides_driverProfileId_active_key";
CREATE UNIQUE INDEX "rides_driverProfileId_active_key"
  ON "rides"("driverProfileId")
  WHERE "driverProfileId" IS NOT NULL
    AND "status" IN ('DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY');

-- A Customer has at most one Ride waiting, searching or running. SCHEDULED rides do not count
-- until they are dispatched. Mirrors ACTIVE_CUSTOMER_RIDE_STATUSES.
DROP INDEX IF EXISTS "rides_customerId_active_key";
CREATE UNIQUE INDEX "rides_customerId_active_key"
  ON "rides"("customerId")
  WHERE "status" IN ('REQUESTED', 'SEARCHING', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY');

-- A Ride has at most one live assignment, and a Driver has at most one ACTIVE assignment.
CREATE UNIQUE INDEX "ride_assignments_active_ride_key"
  ON "ride_assignments"("rideId")
  WHERE "status" IN ('OFFERED', 'ACCEPTED', 'ACTIVE');

CREATE UNIQUE INDEX "ride_assignments_active_driver_key"
  ON "ride_assignments"("driverProfileId")
  WHERE "status" = 'ACTIVE';

-- Data sanity. Existing rows satisfy these; the constraints protect future writes.
ALTER TABLE "rides" ADD CONSTRAINT "rides_passenger_count_check"
  CHECK ("passengerCount" >= 1 AND "passengerCount" <= 20);
ALTER TABLE "rides" ADD CONSTRAINT "rides_pickup_coordinates_check"
  CHECK ("pickupLatitude" BETWEEN -90 AND 90 AND "pickupLongitude" BETWEEN -180 AND 180);
ALTER TABLE "rides" ADD CONSTRAINT "rides_dropoff_coordinates_check"
  CHECK ("dropoffLatitude" BETWEEN -90 AND 90 AND "dropoffLongitude" BETWEEN -180 AND 180);
ALTER TABLE "rides" ADD CONSTRAINT "rides_fare_nonnegative_check"
  CHECK ("estimatedFare" >= 0 AND ("finalFare" IS NULL OR "finalFare" >= 0));
ALTER TABLE "rides" ADD CONSTRAINT "rides_version_nonnegative_check"
  CHECK ("version" >= 0);

-- ============================================================================================
-- 8. Backfill an initial history row for every existing Ride, so history is complete from day one
-- ============================================================================================
INSERT INTO "ride_status_history" ("id", "rideId", "previousStatus", "newStatus", "actorId", "actorRole", "actionSource", "action", "reason", "metadata", "createdAt")
SELECT gen_random_uuid()::text,
       r."id",
       NULL,
       r."status",
       c."userId",
       'CUSTOMER',
       'SYSTEM',
       'BACKFILL',
       'Initial history reconstructed by the Part 13 migration',
       jsonb_build_object('backfill', true),
       r."requestedAt"
FROM "rides" r
JOIN "customer_profiles" c ON c."id" = r."customerId";
