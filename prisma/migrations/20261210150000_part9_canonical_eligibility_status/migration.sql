-- Part 9 follow-up: canonical eligibility status and reasons. Additive and forward-only.

ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'REGISTRATION_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'CONTRACT_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'DISPATCH_CHECK';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'STATUS_CHANGED';

CREATE TYPE "DriverEligibilityStatus" AS ENUM (
  'NOT_ELIGIBLE', 'ELIGIBILITY_REVIEW', 'ELIGIBLE', 'TEMPORARILY_BLOCKED'
);

-- ============================================================================================
-- Latest calculated eligibility (cache, never the source of truth)
-- ============================================================================================
CREATE TABLE "driver_eligibility" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "status" "DriverEligibilityStatus" NOT NULL,
    "reasonCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reasons" JSONB,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "trigger" "EligibilityTrigger" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_eligibility_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "driver_eligibility_driverProfileId_key"
  ON "driver_eligibility"("driverProfileId");
CREATE INDEX "driver_eligibility_status_idx" ON "driver_eligibility"("status");
CREATE INDEX "driver_eligibility_calculatedAt_idx" ON "driver_eligibility"("calculatedAt");

ALTER TABLE "driver_eligibility"
  ADD CONSTRAINT "driver_eligibility_driverProfileId_fkey"
  FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================================
-- Backfill the canonical status on existing history rows
-- ============================================================================================
ALTER TABLE "driver_eligibility_history" ADD COLUMN "previousStatus" "DriverEligibilityStatus";
ALTER TABLE "driver_eligibility_history" ADD COLUMN "status" "DriverEligibilityStatus";
ALTER TABLE "driver_eligibility_history" ADD COLUMN "reasons" JSONB;
ALTER TABLE "driver_eligibility_history" ADD COLUMN "calculatedAt" TIMESTAMP(3);

UPDATE "driver_eligibility_history"
SET
  "status" = CASE WHEN "eligible" THEN 'ELIGIBLE'::"DriverEligibilityStatus" ELSE 'NOT_ELIGIBLE'::"DriverEligibilityStatus" END,
  "previousStatus" = CASE
    WHEN "previousEligible" IS NULL THEN NULL
    WHEN "previousEligible" THEN 'ELIGIBLE'::"DriverEligibilityStatus"
    ELSE 'NOT_ELIGIBLE'::"DriverEligibilityStatus"
  END,
  "calculatedAt" = "createdAt";

ALTER TABLE "driver_eligibility_history" ALTER COLUMN "status" SET NOT NULL;
ALTER TABLE "driver_eligibility_history" ALTER COLUMN "calculatedAt" SET NOT NULL;

CREATE INDEX "driver_eligibility_history_driverProfileId_status_idx"
  ON "driver_eligibility_history"("driverProfileId", "status");

-- Seed the latest-state cache from the latest history row per Driver.
INSERT INTO "driver_eligibility" (
  "id", "driverProfileId", "status", "reasonCodes", "reasons", "calculatedAt", "trigger", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  h."driverProfileId",
  h."status",
  h."reasonCodes",
  h."reasons",
  h."calculatedAt",
  h."trigger",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "driver_eligibility_history" h
JOIN (
  SELECT "driverProfileId", MAX("seq") AS "seq"
  FROM "driver_eligibility_history"
  GROUP BY "driverProfileId"
) latest ON latest."driverProfileId" = h."driverProfileId" AND latest."seq" = h."seq";

-- ============================================================================================
-- New compliance/profile evidence
-- ============================================================================================
ALTER TABLE "driver_profiles" ADD COLUMN "imtRegistrationExpiresAt" TIMESTAMP(3);
CREATE TYPE "ComplianceCheckStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'VALID', 'EXPIRED', 'REJECTED');
ALTER TABLE "driver_profiles" ADD COLUMN "criminalRecordStatus" "ComplianceCheckStatus";
ALTER TABLE "driver_profiles" ADD COLUMN "criminalRecordCheckedAt" TIMESTAMP(3);
ALTER TABLE "driver_profiles" ADD COLUMN "criminalRecordValidUntil" TIMESTAMP(3);

-- ============================================================================================
-- Contract workflow marker (legacy/seed associations stay false)
-- ============================================================================================
ALTER TABLE "driver_operator_associations" ADD COLUMN "contractRequired" BOOLEAN NOT NULL DEFAULT false;
