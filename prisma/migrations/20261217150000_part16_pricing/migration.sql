-- CreateEnum
CREATE TYPE "PricingConfigStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'SCHEDULED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FareQuoteStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'ACCEPTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FareAdjustmentType" AS ENUM ('ADDITIONAL_CHARGE', 'DISCOUNT', 'REFUND_REQUESTED', 'MANUAL_CORRECTION', 'OTHER_APPROVED_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "FareAdjustmentApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PricingHistoryAction" AS ENUM ('CREATED', 'UPDATED', 'ACTIVATED', 'DEACTIVATED', 'SCHEDULED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FareChargeType" AS ENUM ('BOOKING_FEE', 'AIRPORT_SURCHARGE', 'SPECIAL_SERVICE_FEE', 'ADDITIONAL_STOP', 'TOLL', 'ZONE_SURCHARGE', 'OTHER');

-- CreateEnum
CREATE TYPE "FareCalculationMethod" AS ENUM ('FLAT', 'PER_KM', 'PER_MINUTE', 'PER_STOP', 'PERCENTAGE', 'PASS_THROUGH', 'MULTIPLIER');

-- CreateEnum
CREATE TYPE "FareReviewStatus" AS ENUM ('PENDING', 'FAILED', 'NEEDS_REVIEW', 'RESOLVED');

-- AlterTable
ALTER TABLE "rides" ADD COLUMN     "fareQuoteId" TEXT;

-- CreateTable
CREATE TABLE "pricing_configs" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "serviceType" TEXT,
    "vehicleCategory" "VehicleType",
    "serviceAreaId" TEXT,
    "baseFare" DECIMAL(12,2) NOT NULL,
    "pricePerKm" DECIMAL(12,4) NOT NULL,
    "pricePerMinute" DECIMAL(12,4) NOT NULL,
    "minimumFare" DECIMAL(12,2) NOT NULL,
    "waitingChargePerMinute" DECIMAL(12,4) NOT NULL,
    "freeWaitingMinutes" INTEGER NOT NULL DEFAULT 0,
    "bookingFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "surgeMultiplier" DECIMAL(6,2) NOT NULL DEFAULT 1,
    "surgeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "surgeEligibleComponents" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "taxPolicy" JSONB,
    "status" "PricingConfigStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "supersedesConfigId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_config_additional_charges" (
    "id" TEXT NOT NULL,
    "pricingConfigId" TEXT NOT NULL,
    "chargeType" "FareChargeType" NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,4) NOT NULL,
    "calculationMethod" "FareCalculationMethod" NOT NULL,
    "applicability" JSONB,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveUntil" TIMESTAMP(3),
    "currency" TEXT NOT NULL,
    "taxTreatment" TEXT,
    "evidenceRequired" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_config_additional_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fare_quotes" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "pricingConfigId" TEXT NOT NULL,
    "pricingConfigVersion" INTEGER NOT NULL,
    "serviceType" TEXT,
    "vehicleType" "VehicleType",
    "vehicleClass" "VehicleClass",
    "pickup" JSONB NOT NULL,
    "destination" JSONB NOT NULL,
    "stopsSnapshot" JSONB,
    "estimatedDistance" DECIMAL(10,2) NOT NULL,
    "estimatedDuration" INTEGER NOT NULL,
    "distanceSource" TEXT NOT NULL,
    "durationSource" TEXT NOT NULL,
    "fareBreakdown" JSONB NOT NULL,
    "pricingSnapshot" JSONB NOT NULL,
    "estimatedFare" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "surgeMultiplier" DECIMAL(6,2) NOT NULL DEFAULT 1,
    "discountSnapshot" JSONB,
    "taxSnapshot" JSONB,
    "status" "FareQuoteStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fare_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_fares" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "quoteId" TEXT,
    "customerId" TEXT NOT NULL,
    "driverId" TEXT,
    "operatorId" TEXT,
    "pricingConfigId" TEXT NOT NULL,
    "pricingConfigVersion" INTEGER NOT NULL,
    "distance" DECIMAL(10,2) NOT NULL,
    "duration" INTEGER NOT NULL,
    "waitingDuration" INTEGER NOT NULL DEFAULT 0,
    "distanceSource" TEXT NOT NULL,
    "durationSource" TEXT NOT NULL,
    "fareBreakdown" JSONB NOT NULL,
    "pricingSnapshot" JSONB NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "finalPayableAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "calculationVersion" TEXT NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ride_fares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fare_adjustments" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "rideFareId" TEXT NOT NULL,
    "adjustmentType" "FareAdjustmentType" NOT NULL,
    "originalAmount" DECIMAL(12,2) NOT NULL,
    "adjustmentAmount" DECIMAL(12,2) NOT NULL,
    "adjustedAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "approvalStatus" "FareAdjustmentApprovalStatus" NOT NULL DEFAULT 'APPROVED',
    "approvedById" TEXT,
    "evidenceReference" TEXT,
    "paymentReference" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fare_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_history" (
    "id" TEXT NOT NULL,
    "pricingConfigId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" "PricingHistoryAction" NOT NULL,
    "beforeSnapshot" JSONB,
    "afterSnapshot" JSONB,
    "changedByUserId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pricing_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fare_waiting_charges" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "rideFareId" TEXT,
    "startTimestamp" TIMESTAMP(3) NOT NULL,
    "endTimestamp" TIMESTAMP(3) NOT NULL,
    "billableDurationMinutes" INTEGER NOT NULL,
    "freeWaitingMinutes" INTEGER NOT NULL,
    "appliedRate" DECIMAL(12,4) NOT NULL,
    "calculatedAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fare_waiting_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fare_calculation_issues" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "status" "FareReviewStatus" NOT NULL DEFAULT 'PENDING',
    "errorCode" TEXT NOT NULL,
    "errorMessage" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "details" JSONB,
    "lastAttemptAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fare_calculation_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fare_reconciliation_issues" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "rideFareId" TEXT,
    "issueType" TEXT NOT NULL,
    "details" JSONB,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "fare_reconciliation_issues_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pricing_configs_status_serviceType_vehicleCategory_effectiv_idx" ON "pricing_configs"("status", "serviceType", "vehicleCategory", "effectiveFrom");

-- CreateIndex
CREATE INDEX "pricing_configs_serviceAreaId_idx" ON "pricing_configs"("serviceAreaId");

-- CreateIndex
CREATE UNIQUE INDEX "pricing_configs_name_version_key" ON "pricing_configs"("name", "version");

-- CreateIndex
CREATE INDEX "pricing_config_additional_charges_pricingConfigId_isActive_idx" ON "pricing_config_additional_charges"("pricingConfigId", "isActive");

-- CreateIndex
CREATE INDEX "fare_quotes_customerId_status_idx" ON "fare_quotes"("customerId", "status");

-- CreateIndex
CREATE INDEX "fare_quotes_status_expiresAt_idx" ON "fare_quotes"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "fare_quotes_pricingConfigId_idx" ON "fare_quotes"("pricingConfigId");

-- CreateIndex
CREATE UNIQUE INDEX "ride_fares_rideId_key" ON "ride_fares"("rideId");

-- CreateIndex
CREATE INDEX "ride_fares_pricingConfigId_idx" ON "ride_fares"("pricingConfigId");

-- CreateIndex
CREATE INDEX "ride_fares_customerId_idx" ON "ride_fares"("customerId");

-- CreateIndex
CREATE INDEX "ride_fares_driverId_idx" ON "ride_fares"("driverId");

-- CreateIndex
CREATE INDEX "ride_fares_operatorId_idx" ON "ride_fares"("operatorId");

-- CreateIndex
CREATE INDEX "ride_fares_calculatedAt_idx" ON "ride_fares"("calculatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "fare_adjustments_idempotencyKey_key" ON "fare_adjustments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "fare_adjustments_rideId_createdAt_idx" ON "fare_adjustments"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "fare_adjustments_rideFareId_idx" ON "fare_adjustments"("rideFareId");

-- CreateIndex
CREATE INDEX "fare_adjustments_approvalStatus_idx" ON "fare_adjustments"("approvalStatus");

-- CreateIndex
CREATE INDEX "pricing_history_pricingConfigId_createdAt_idx" ON "pricing_history"("pricingConfigId", "createdAt");

-- CreateIndex
CREATE INDEX "pricing_history_action_createdAt_idx" ON "pricing_history"("action", "createdAt");

-- CreateIndex
CREATE INDEX "fare_waiting_charges_rideId_idx" ON "fare_waiting_charges"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "fare_waiting_charges_rideId_startTimestamp_endTimestamp_sou_key" ON "fare_waiting_charges"("rideId", "startTimestamp", "endTimestamp", "source");

-- CreateIndex
CREATE UNIQUE INDEX "fare_calculation_issues_rideId_key" ON "fare_calculation_issues"("rideId");

-- CreateIndex
CREATE INDEX "fare_calculation_issues_status_updatedAt_idx" ON "fare_calculation_issues"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "fare_reconciliation_issues_resolved_createdAt_idx" ON "fare_reconciliation_issues"("resolved", "createdAt");

-- CreateIndex
CREATE INDEX "fare_reconciliation_issues_rideId_idx" ON "fare_reconciliation_issues"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "rides_fareQuoteId_key" ON "rides"("fareQuoteId");

-- AddForeignKey
ALTER TABLE "pricing_configs" ADD CONSTRAINT "pricing_configs_serviceAreaId_fkey" FOREIGN KEY ("serviceAreaId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pricing_config_additional_charges" ADD CONSTRAINT "pricing_config_additional_charges_pricingConfigId_fkey" FOREIGN KEY ("pricingConfigId") REFERENCES "pricing_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_quotes" ADD CONSTRAINT "fare_quotes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_quotes" ADD CONSTRAINT "fare_quotes_pricingConfigId_fkey" FOREIGN KEY ("pricingConfigId") REFERENCES "pricing_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_fares" ADD CONSTRAINT "ride_fares_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_fares" ADD CONSTRAINT "ride_fares_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "fare_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_fares" ADD CONSTRAINT "ride_fares_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_fares" ADD CONSTRAINT "ride_fares_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "driver_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_fares" ADD CONSTRAINT "ride_fares_pricingConfigId_fkey" FOREIGN KEY ("pricingConfigId") REFERENCES "pricing_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_adjustments" ADD CONSTRAINT "fare_adjustments_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_adjustments" ADD CONSTRAINT "fare_adjustments_rideFareId_fkey" FOREIGN KEY ("rideFareId") REFERENCES "ride_fares"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pricing_history" ADD CONSTRAINT "pricing_history_pricingConfigId_fkey" FOREIGN KEY ("pricingConfigId") REFERENCES "pricing_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_waiting_charges" ADD CONSTRAINT "fare_waiting_charges_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fare_waiting_charges" ADD CONSTRAINT "fare_waiting_charges_rideFareId_fkey" FOREIGN KEY ("rideFareId") REFERENCES "ride_fares"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_fareQuoteId_fkey" FOREIGN KEY ("fareQuoteId") REFERENCES "fare_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Part 16 integrity rules (Prisma cannot express these).

-- One live (ACTIVE or SCHEDULED) configuration per (serviceType, vehicleCategory, serviceAreaId) scope.
CREATE UNIQUE INDEX "pricing_configs_one_live_per_scope_idx"
  ON "pricing_configs" ("serviceType", "vehicleCategory", "serviceAreaId") NULLS NOT DISTINCT
  WHERE "status" IN ('ACTIVE', 'SCHEDULED');

ALTER TABLE "pricing_configs"
  ADD CONSTRAINT "pricing_configs_amounts_check" CHECK (
    "baseFare" >= 0 AND "pricePerKm" >= 0 AND "pricePerMinute" >= 0 AND "minimumFare" >= 0
    AND "waitingChargePerMinute" >= 0 AND "freeWaitingMinutes" >= 0 AND "bookingFee" >= 0
    AND "surgeMultiplier" >= 1
    AND ("effectiveUntil" IS NULL OR "effectiveUntil" > "effectiveFrom")
  );

ALTER TABLE "pricing_config_additional_charges"
  ADD CONSTRAINT "pricing_config_additional_charges_amount_check" CHECK ("amount" >= 0);

ALTER TABLE "fare_quotes"
  ADD CONSTRAINT "fare_quotes_amounts_check" CHECK (
    "estimatedDistance" >= 0 AND "estimatedDuration" >= 0 AND "estimatedFare" >= 0
    AND "surgeMultiplier" >= 1
  );

ALTER TABLE "ride_fares"
  ADD CONSTRAINT "ride_fares_amounts_check" CHECK (
    "distance" >= 0 AND "duration" >= 0 AND "waitingDuration" >= 0
    AND "subtotal" >= 0 AND "discountAmount" >= 0 AND "taxAmount" >= 0
    AND "finalPayableAmount" >= 0
  );

ALTER TABLE "fare_adjustments"
  ADD CONSTRAINT "fare_adjustments_amounts_check" CHECK (
    "originalAmount" >= 0 AND "adjustedAmount" >= 0 AND "adjustmentAmount" <> 0
  );

ALTER TABLE "fare_waiting_charges"
  ADD CONSTRAINT "fare_waiting_charges_check" CHECK (
    "endTimestamp" >= "startTimestamp" AND "billableDurationMinutes" >= 0
    AND "freeWaitingMinutes" >= 0 AND "appliedRate" >= 0 AND "calculatedAmount" >= 0
  );

-- Discount redemption idempotency: one redemption per (ride, promo code).
CREATE UNIQUE INDEX "promo_usages_ride_promo_unique_idx"
  ON "promo_usages" ("rideId", "promoCodeId")
  WHERE "rideId" IS NOT NULL;

-- RideFare is immutable once written. Rows may only be removed by the Ride cascade.
CREATE OR REPLACE FUNCTION "fare_ride_fares_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ride_fares rows are immutable' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ride_fares_immutable_trigger"
  BEFORE UPDATE ON "ride_fares"
  FOR EACH ROW EXECUTE FUNCTION "fare_ride_fares_immutable"();

-- Fare quotes keep their pricing snapshot and amounts immutable; lifecycle columns may change.
CREATE OR REPLACE FUNCTION "fare_quotes_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."customerId" IS DISTINCT FROM OLD."customerId"
     OR NEW."pricingConfigId" IS DISTINCT FROM OLD."pricingConfigId"
     OR NEW."pricingConfigVersion" IS DISTINCT FROM OLD."pricingConfigVersion"
     OR NEW."pickup" IS DISTINCT FROM OLD."pickup"
     OR NEW."destination" IS DISTINCT FROM OLD."destination"
     OR NEW."stopsSnapshot" IS DISTINCT FROM OLD."stopsSnapshot"
     OR NEW."estimatedDistance" IS DISTINCT FROM OLD."estimatedDistance"
     OR NEW."estimatedDuration" IS DISTINCT FROM OLD."estimatedDuration"
     OR NEW."distanceSource" IS DISTINCT FROM OLD."distanceSource"
     OR NEW."durationSource" IS DISTINCT FROM OLD."durationSource"
     OR NEW."fareBreakdown" IS DISTINCT FROM OLD."fareBreakdown"
     OR NEW."pricingSnapshot" IS DISTINCT FROM OLD."pricingSnapshot"
     OR NEW."estimatedFare" IS DISTINCT FROM OLD."estimatedFare"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."surgeMultiplier" IS DISTINCT FROM OLD."surgeMultiplier"
     OR NEW."discountSnapshot" IS DISTINCT FROM OLD."discountSnapshot"
     OR NEW."taxSnapshot" IS DISTINCT FROM OLD."taxSnapshot"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
  THEN
    RAISE EXCEPTION 'fare_quotes calculation fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "fare_quotes_immutable_trigger"
  BEFORE UPDATE ON "fare_quotes"
  FOR EACH ROW EXECUTE FUNCTION "fare_quotes_immutable"();

-- Fare adjustments preserve their original amounts, actor, reason and type.
CREATE OR REPLACE FUNCTION "fare_adjustments_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."rideId" IS DISTINCT FROM OLD."rideId"
     OR NEW."rideFareId" IS DISTINCT FROM OLD."rideFareId"
     OR NEW."adjustmentType" IS DISTINCT FROM OLD."adjustmentType"
     OR NEW."originalAmount" IS DISTINCT FROM OLD."originalAmount"
     OR NEW."adjustmentAmount" IS DISTINCT FROM OLD."adjustmentAmount"
     OR NEW."adjustedAmount" IS DISTINCT FROM OLD."adjustedAmount"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."actorId" IS DISTINCT FROM OLD."actorId"
  THEN
    RAISE EXCEPTION 'fare_adjustments financial fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "fare_adjustments_immutable_trigger"
  BEFORE UPDATE ON "fare_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "fare_adjustments_immutable"();

CREATE TRIGGER "fare_adjustments_no_delete_trigger"
  BEFORE DELETE ON "fare_adjustments"
  FOR EACH ROW EXECUTE FUNCTION "fare_ride_fares_immutable"();

-- PricingHistory is append-only.
CREATE TRIGGER "pricing_history_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "pricing_history"
  FOR EACH ROW EXECUTE FUNCTION "fare_ride_fares_immutable"();

-- Baseline version-1 configuration migrated from the legacy PricingRule rows, so existing vehicle
-- types keep working through the versioned PricingConfig path. The booking fee / tax values mirror
-- the legacy constants as explicit configuration data (never code defaults) pending business and
-- accounting confirmation (Part 16 Â§27).
INSERT INTO "pricing_configs" (
  "id", "name", "version", "vehicleCategory", "baseFare", "pricePerKm", "pricePerMinute",
  "minimumFare", "waitingChargePerMinute", "freeWaitingMinutes", "bookingFee",
  "surgeMultiplier", "surgeEnabled", "surgeEligibleComponents", "currency",
  "taxPolicy", "status", "effectiveFrom", "createdBy", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  'baseline-' || lower(r."vehicleType"::text),
  1,
  r."vehicleType",
  r."baseFare"::numeric(12,2),
  r."perKmRate"::numeric(12,4),
  r."perMinRate"::numeric(12,4),
  0,
  0,
  0,
  0.50,
  1.00,
  false,
  ARRAY[]::text[],
  'EUR',
  '{"mode":"EXCLUSIVE","rate":"0.05","label":"LEGACY_BASELINE_PENDING_APPROVAL","taxableComponents":["BASE_FARE","DISTANCE_FARE","TIME_FARE","WAITING_CHARGE","ADDITIONAL_CHARGE","SURGE_ADJUSTMENT","BOOKING_FEE"]}'::jsonb,
  'ACTIVE',
  now(),
  'SYSTEM',
  now(),
  now()
FROM "pricing_rules" r
WHERE NOT EXISTS (
  SELECT 1 FROM "pricing_configs" c
  WHERE c."name" = 'baseline-' || lower(r."vehicleType"::text) AND c."version" = 1
);

INSERT INTO "pricing_history" ("id", "pricingConfigId", "version", "action", "afterSnapshot", "changedByUserId", "reason", "createdAt")
SELECT
  gen_random_uuid()::text, c."id", c."version", 'CREATED',
  jsonb_build_object('name', c."name", 'version', c."version", 'vehicleCategory', c."vehicleCategory", 'status', c."status", 'currency', c."currency"),
  NULL, 'Part 16 baseline migration', now()
FROM "pricing_configs" c
WHERE c."createdBy" = 'SYSTEM'
  AND NOT EXISTS (
    SELECT 1 FROM "pricing_history" h WHERE h."pricingConfigId" = c."id" AND h."action" = 'CREATED'
  );
