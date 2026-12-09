-- Part 9: Driver Eligibility Management. Forward-only and additive.
-- Adds management triggers, manual overrides and an append-only management audit. No existing row,
-- column or enum value is changed or removed.

-- ============================================================================================
-- New observation triggers. Added first because PostgreSQL cannot use a new enum value in the
-- same transaction that creates it.
-- ============================================================================================
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'KYC_REVIEW';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'DOCUMENT_REVIEW';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'ASSOCIATION_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'OPERATOR_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'VEHICLE_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'ASSIGNMENT_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'OVERRIDE_CHANGE';
ALTER TYPE "EligibilityTrigger" ADD VALUE IF NOT EXISTS 'USER_STATUS_CHANGE';

-- ============================================================================================
-- Manual overrides
-- ============================================================================================
CREATE TYPE "DriverEligibilityOverrideKind" AS ENUM ('BLOCK', 'EXEMPTION');
CREATE TYPE "DriverEligibilityOverrideStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

CREATE TABLE "driver_eligibility_overrides" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "kind" "DriverEligibilityOverrideKind" NOT NULL,
    "status" "DriverEligibilityOverrideStatus" NOT NULL DEFAULT 'ACTIVE',
    "reasonCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdById" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revocationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_eligibility_overrides_pkey" PRIMARY KEY ("id")
);

-- A Driver has at most one live override of each kind. An expired override is marked EXPIRED by the
-- service before a new one is created, so this index never blocks a legitimate replacement.
CREATE UNIQUE INDEX "driver_eligibility_overrides_driverProfileId_kind_active_key"
  ON "driver_eligibility_overrides"("driverProfileId", "kind")
  WHERE "status" = 'ACTIVE';

CREATE INDEX "driver_eligibility_overrides_driverProfileId_status_idx"
  ON "driver_eligibility_overrides"("driverProfileId", "status");
CREATE INDEX "driver_eligibility_overrides_driverProfileId_kind_status_idx"
  ON "driver_eligibility_overrides"("driverProfileId", "kind", "status");
CREATE INDEX "driver_eligibility_overrides_status_expiresAt_idx"
  ON "driver_eligibility_overrides"("status", "expiresAt");

ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_driverProfileId_fkey"
  FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_revokedById_fkey"
  FOREIGN KEY ("revokedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_window_chk"
  CHECK ("expiresAt" IS NULL OR "expiresAt" > "startsAt");
ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_kind_chk"
  CHECK (
    ("kind" = 'BLOCK' AND cardinality("reasonCodes") = 0)
    OR ("kind" = 'EXEMPTION' AND cardinality("reasonCodes") > 0)
  );
ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_revoked_chk"
  CHECK ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL);
ALTER TABLE "driver_eligibility_overrides"
  ADD CONSTRAINT "driver_eligibility_overrides_expired_chk"
  CHECK ("status" <> 'EXPIRED' OR "expiresAt" IS NOT NULL);

-- ============================================================================================
-- Management audit
-- ============================================================================================
CREATE TYPE "DriverEligibilityAuditAction" AS ENUM (
  'RECHECKED', 'OVERRIDE_CREATED', 'OVERRIDE_REVOKED', 'OVERRIDE_EXPIRED'
);

CREATE TABLE "driver_eligibility_audit" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "action" "DriverEligibilityAuditAction" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_eligibility_audit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "driver_eligibility_audit_driverProfileId_createdAt_idx"
  ON "driver_eligibility_audit"("driverProfileId", "createdAt");

ALTER TABLE "driver_eligibility_audit"
  ADD CONSTRAINT "driver_eligibility_audit_driverProfileId_fkey"
  FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "driver_eligibility_audit"
  ADD CONSTRAINT "driver_eligibility_audit_actorId_fkey"
  FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
