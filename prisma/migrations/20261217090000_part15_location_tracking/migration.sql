-- CreateEnum
CREATE TYPE "LocationSource" AS ENUM ('GPS', 'NETWORK', 'FUSED', 'MANUAL', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "DriverLocationFreshness" AS ENUM ('FRESH', 'STALE');

-- CreateEnum
CREATE TYPE "RideTrackingSessionStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'REVOKED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "GeofenceType" AS ENUM ('PICKUP', 'DESTINATION', 'SERVICE_AREA', 'RESTRICTED_ZONE', 'OPERATIONAL_AREA', 'OTHER');

-- CreateEnum
CREATE TYPE "GeofenceStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "LocationRiskSignalType" AS ENUM ('LARGE_JUMP', 'IMPOSSIBLE_SPEED', 'REPEATED_COORDINATES', 'INCONSISTENT_TIMESTAMP', 'REPEATED_POOR_ACCURACY', 'SEQUENCE_CONFLICT', 'OTHER');

-- CreateTable
CREATE TABLE "driver_location_states" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "rideId" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION NOT NULL,
    "altitude" DOUBLE PRECISION,
    "heading" DOUBLE PRECISION,
    "speed" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sequence" INTEGER,
    "source" "LocationSource" NOT NULL DEFAULT 'GPS',
    "freshness" "DriverLocationFreshness" NOT NULL DEFAULT 'FRESH',
    "deviceId" TEXT,
    "sessionId" TEXT,
    "staleAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_location_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_location_history" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "rideId" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION NOT NULL,
    "altitude" DOUBLE PRECISION,
    "heading" DOUBLE PRECISION,
    "speed" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sequence" INTEGER,
    "source" "LocationSource" NOT NULL DEFAULT 'GPS',
    "deviceId" TEXT,
    "sessionId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_location_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_tracking_sessions" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "customerProfileId" TEXT NOT NULL,
    "status" "RideTrackingSessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revocationReason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_tracking_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "geofences" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "centerLatitude" DOUBLE PRECISION NOT NULL,
    "centerLongitude" DOUBLE PRECISION NOT NULL,
    "radiusMeters" DOUBLE PRECISION NOT NULL,
    "type" "GeofenceType" NOT NULL DEFAULT 'OPERATIONAL_AREA',
    "status" "GeofenceStatus" NOT NULL DEFAULT 'ACTIVE',
    "serviceArea" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "geofences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "location_risk_signals" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "rideId" TEXT,
    "type" "LocationRiskSignalType" NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "location_risk_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_location_preferences" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "trackingEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_location_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_location_states_driverProfileId_key" ON "driver_location_states"("driverProfileId");

-- CreateIndex
CREATE INDEX "driver_location_states_freshness_receivedAt_idx" ON "driver_location_states"("freshness", "receivedAt");

-- CreateIndex
CREATE INDEX "driver_location_states_rideId_idx" ON "driver_location_states"("rideId");

-- CreateIndex
CREATE INDEX "driver_location_states_receivedAt_idx" ON "driver_location_states"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_location_history_dedupeKey_key" ON "driver_location_history"("dedupeKey");

-- CreateIndex
CREATE INDEX "driver_location_history_driverProfileId_recordedAt_idx" ON "driver_location_history"("driverProfileId", "recordedAt");

-- CreateIndex
CREATE INDEX "driver_location_history_rideId_recordedAt_idx" ON "driver_location_history"("rideId", "recordedAt");

-- CreateIndex
CREATE INDEX "driver_location_history_receivedAt_idx" ON "driver_location_history"("receivedAt");

-- CreateIndex
CREATE INDEX "ride_tracking_sessions_rideId_status_idx" ON "ride_tracking_sessions"("rideId", "status");

-- CreateIndex
CREATE INDEX "ride_tracking_sessions_driverProfileId_status_idx" ON "ride_tracking_sessions"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "ride_tracking_sessions_customerProfileId_status_idx" ON "ride_tracking_sessions"("customerProfileId", "status");

-- CreateIndex
CREATE INDEX "ride_tracking_sessions_status_updatedAt_idx" ON "ride_tracking_sessions"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "geofences_status_type_idx" ON "geofences"("status", "type");

-- CreateIndex
CREATE INDEX "location_risk_signals_driverProfileId_createdAt_idx" ON "location_risk_signals"("driverProfileId", "createdAt");

-- CreateIndex
CREATE INDEX "location_risk_signals_type_createdAt_idx" ON "location_risk_signals"("type", "createdAt");

-- CreateIndex
CREATE INDEX "location_risk_signals_rideId_createdAt_idx" ON "location_risk_signals"("rideId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_location_preferences_driverProfileId_key" ON "driver_location_preferences"("driverProfileId");

-- AddForeignKey
ALTER TABLE "driver_location_states" ADD CONSTRAINT "driver_location_states_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_location_states" ADD CONSTRAINT "driver_location_states_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_location_history" ADD CONSTRAINT "driver_location_history_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_location_history" ADD CONSTRAINT "driver_location_history_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_tracking_sessions" ADD CONSTRAINT "ride_tracking_sessions_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_tracking_sessions" ADD CONSTRAINT "ride_tracking_sessions_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_tracking_sessions" ADD CONSTRAINT "ride_tracking_sessions_customerProfileId_fkey" FOREIGN KEY ("customerProfileId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_risk_signals" ADD CONSTRAINT "location_risk_signals_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_risk_signals" ADD CONSTRAINT "location_risk_signals_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_location_preferences" ADD CONSTRAINT "driver_location_preferences_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most one ACTIVE tracking session per Ride (Prisma cannot express partial unique indexes).
CREATE UNIQUE INDEX "ride_tracking_sessions_one_active_per_ride" ON "ride_tracking_sessions"("rideId") WHERE "status" = 'ACTIVE';
