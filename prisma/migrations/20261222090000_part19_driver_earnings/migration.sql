-- CreateEnum
CREATE TYPE "DriverEarningType" AS ENUM ('FIXED', 'PERCENTAGE', 'DISTANCE_BASED', 'TIME_BASED', 'HYBRID');

-- CreateEnum
CREATE TYPE "DriverCommissionType" AS ENUM ('FIXED', 'PERCENTAGE', 'NONE');

-- CreateEnum
CREATE TYPE "DriverEarningPolicyStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "DriverEarningStatus" AS ENUM ('PENDING', 'PROCESSING', 'AVAILABLE', 'ON_HOLD', 'PAID', 'PARTIALLY_PAID', 'REVERSED', 'ADJUSTED');

-- CreateEnum
CREATE TYPE "DriverPayoutResponsibility" AS ENUM ('UNCONFIRMED', 'PLATFORM', 'OPERATOR');

-- CreateEnum
CREATE TYPE "DriverEarningAdjustmentType" AS ENUM ('BONUS', 'INCENTIVE', 'CORRECTION_CREDIT', 'CORRECTION_DEBIT', 'PENALTY', 'DEDUCTION', 'REFUND_ADJUSTMENT', 'REVERSAL');

-- CreateEnum
CREATE TYPE "DriverEarningAdjustmentStatus" AS ENUM ('PENDING_APPROVAL', 'APPLIED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DriverEarningAdjustmentSource" AS ENUM ('ADMIN', 'REFUND');

-- CreateEnum
CREATE TYPE "DriverEarningIssueStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "DriverPayoutStatus" AS ENUM ('REQUESTED', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED', 'REQUIRES_REVIEW');

-- CreateEnum
CREATE TYPE "DriverPayoutMethod" AS ENUM ('BANK_TRANSFER', 'PROVIDER_ACCOUNT');

-- CreateEnum
CREATE TYPE "DriverPayoutDestinationStatus" AS ENUM ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "DriverPayoutAttemptStatus" AS ENUM ('INITIATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN');

-- CreateEnum
CREATE TYPE "DriverPayoutAllocationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "DriverFinanceCheck" AS ENUM ('MISSING_LEDGER_POSTING', 'LEDGER_AMOUNT_MISMATCH', 'PAYABLE_BALANCE_MISMATCH', 'ADJUSTMENT_MISMATCH', 'PAYOUT_LEDGER_MISMATCH', 'STALE_RESERVATION', 'UNCERTAIN_PAYOUT', 'REFUND_REVIEW_REQUIRED');

-- CreateEnum
CREATE TYPE "DriverFinanceRecordStatus" AS ENUM ('OPEN', 'RESOLVED', 'ESCALATED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FleetManagerPermission" ADD VALUE 'EARNING_VIEW';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'PAYOUT_VIEW';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'PAYOUT_REVIEW';

-- CreateTable
CREATE TABLE "driver_earning_policies" (
    "id" TEXT NOT NULL,
    "policyKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "earningType" "DriverEarningType" NOT NULL,
    "fixedAmount" DECIMAL(12,2),
    "percentageRate" DECIMAL(7,4),
    "perKmRate" DECIMAL(12,4),
    "perMinuteRate" DECIMAL(12,4),
    "commissionType" "DriverCommissionType" NOT NULL,
    "commissionValue" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "fixedDeduction" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "eligibleFareComponents" TEXT[],
    "excludeIncludedTax" BOOLEAN NOT NULL DEFAULT true,
    "applicableRideTypes" TEXT[],
    "applicableOperators" TEXT[],
    "applicableContractTypes" "AssociationContractType"[],
    "ownerOperatorId" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "status" "DriverEarningPolicyStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_earning_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_earnings" (
    "id" TEXT NOT NULL,
    "earningReference" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "operatorId" TEXT,
    "rideId" TEXT NOT NULL,
    "rideReference" TEXT NOT NULL,
    "rideType" TEXT,
    "rideCompletedAt" TIMESTAMP(3) NOT NULL,
    "paymentReference" TEXT,
    "finalFareReference" TEXT NOT NULL,
    "grossEligibleAmount" DECIMAL(12,2) NOT NULL,
    "platformCommission" DECIMAL(12,2) NOT NULL,
    "deductions" DECIMAL(12,2) NOT NULL,
    "bonuses" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "tips" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "netEarningAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "adjustmentAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reservedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "earningStatus" "DriverEarningStatus" NOT NULL DEFAULT 'PENDING',
    "payoutResponsibility" "DriverPayoutResponsibility" NOT NULL DEFAULT 'UNCONFIRMED',
    "heldFromStatus" "DriverEarningStatus",
    "holdReason" TEXT,
    "systemHold" BOOLEAN NOT NULL DEFAULT false,
    "ledgerTransactionId" TEXT,
    "earningPolicyId" TEXT NOT NULL,
    "earningPolicyVersion" INTEGER NOT NULL,
    "earningPolicySnapshot" JSONB NOT NULL,
    "calculationBreakdown" JSONB NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "availableAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_earnings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_earning_history" (
    "id" TEXT NOT NULL,
    "earningId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" "DriverEarningStatus",
    "newStatus" "DriverEarningStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_earning_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_earning_adjustments" (
    "id" TEXT NOT NULL,
    "adjustmentReference" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "earningId" TEXT NOT NULL,
    "adjustmentType" "DriverEarningAdjustmentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "sourceType" "DriverEarningAdjustmentSource" NOT NULL,
    "sourceReference" TEXT,
    "sourceAmount" DECIMAL(12,2),
    "status" "DriverEarningAdjustmentStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "createdBy" TEXT,
    "approvedBy" TEXT,
    "makerCheckerRequestId" TEXT,
    "ledgerTransactionId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_earning_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_earning_issues" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverId" TEXT,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "DriverEarningIssueStatus" NOT NULL DEFAULT 'OPEN',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "driver_earning_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_destinations" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "destinationType" "DriverPayoutMethod" NOT NULL,
    "accountHolderName" TEXT NOT NULL,
    "bankName" TEXT,
    "encryptedAccountDetails" TEXT NOT NULL,
    "accountLast4" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "accountFingerprint" TEXT NOT NULL,
    "providerAccountReference" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "verificationStatus" "DriverPayoutDestinationStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "verifiedAt" TIMESTAMP(3),
    "verifiedById" TEXT,
    "statusReason" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "deactivatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_payout_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_destination_history" (
    "id" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" "DriverPayoutDestinationStatus",
    "newStatus" "DriverPayoutDestinationStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_payout_destination_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payouts" (
    "id" TEXT NOT NULL,
    "payoutReference" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "operatorId" TEXT,
    "requestedAmount" DECIMAL(12,2) NOT NULL,
    "approvedAmount" DECIMAL(12,2),
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "payoutMethod" "DriverPayoutMethod" NOT NULL,
    "payoutDestinationId" TEXT NOT NULL,
    "destinationSnapshot" JSONB NOT NULL,
    "payoutStatus" "DriverPayoutStatus" NOT NULL DEFAULT 'REQUESTED',
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "reviewReason" TEXT,
    "operatorReviewRequired" BOOLEAN NOT NULL DEFAULT false,
    "operatorReviewedById" TEXT,
    "operatorReviewedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_history" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" "DriverPayoutStatus",
    "newStatus" "DriverPayoutStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_payout_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_attempts" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "attemptReference" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "status" "DriverPayoutAttemptStatus" NOT NULL DEFAULT 'INITIATED',
    "requestMetadata" JSONB,
    "responseMetadata" JSONB,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "initiatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_payout_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_allocations" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "earningId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "DriverPayoutAllocationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "driver_payout_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_payout_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payoutId" TEXT,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_payout_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_finance_reconciliation_records" (
    "id" TEXT NOT NULL,
    "check" "DriverFinanceCheck" NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "expectedValue" TEXT,
    "actualValue" TEXT,
    "status" "DriverFinanceRecordStatus" NOT NULL DEFAULT 'OPEN',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),

    CONSTRAINT "driver_finance_reconciliation_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_finance_reports" (
    "id" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_finance_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_earning_policies_status_effectiveFrom_idx" ON "driver_earning_policies"("status", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_policies_policyKey_version_key" ON "driver_earning_policies"("policyKey", "version");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earnings_earningReference_key" ON "driver_earnings"("earningReference");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earnings_rideId_key" ON "driver_earnings"("rideId");

-- CreateIndex
CREATE INDEX "driver_earnings_driverId_earningStatus_idx" ON "driver_earnings"("driverId", "earningStatus");

-- CreateIndex
CREATE INDEX "driver_earnings_driverId_rideCompletedAt_idx" ON "driver_earnings"("driverId", "rideCompletedAt");

-- CreateIndex
CREATE INDEX "driver_earnings_operatorId_rideCompletedAt_idx" ON "driver_earnings"("operatorId", "rideCompletedAt");

-- CreateIndex
CREATE INDEX "driver_earnings_earningStatus_createdAt_idx" ON "driver_earnings"("earningStatus", "createdAt");

-- CreateIndex
CREATE INDEX "driver_earning_history_earningId_createdAt_idx" ON "driver_earning_history"("earningId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_adjustments_adjustmentReference_key" ON "driver_earning_adjustments"("adjustmentReference");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_adjustments_makerCheckerRequestId_key" ON "driver_earning_adjustments"("makerCheckerRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_adjustments_idempotencyKey_key" ON "driver_earning_adjustments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "driver_earning_adjustments_driverId_createdAt_idx" ON "driver_earning_adjustments"("driverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_adjustments_earningId_sourceType_sourceRefer_key" ON "driver_earning_adjustments"("earningId", "sourceType", "sourceReference");

-- CreateIndex
CREATE UNIQUE INDEX "driver_earning_issues_rideId_key" ON "driver_earning_issues"("rideId");

-- CreateIndex
CREATE INDEX "driver_earning_issues_status_lastSeenAt_idx" ON "driver_earning_issues"("status", "lastSeenAt");

-- CreateIndex
CREATE INDEX "driver_payout_destinations_driverId_verificationStatus_idx" ON "driver_payout_destinations"("driverId", "verificationStatus");

-- CreateIndex
CREATE INDEX "driver_payout_destination_history_destinationId_createdAt_idx" ON "driver_payout_destination_history"("destinationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_payouts_payoutReference_key" ON "driver_payouts"("payoutReference");

-- CreateIndex
CREATE UNIQUE INDEX "driver_payouts_idempotencyKey_key" ON "driver_payouts"("idempotencyKey");

-- CreateIndex
CREATE INDEX "driver_payouts_driverId_createdAt_idx" ON "driver_payouts"("driverId", "createdAt");

-- CreateIndex
CREATE INDEX "driver_payouts_operatorId_createdAt_idx" ON "driver_payouts"("operatorId", "createdAt");

-- CreateIndex
CREATE INDEX "driver_payouts_payoutStatus_updatedAt_idx" ON "driver_payouts"("payoutStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "driver_payouts_providerReference_idx" ON "driver_payouts"("providerReference");

-- CreateIndex
CREATE INDEX "driver_payout_history_payoutId_createdAt_idx" ON "driver_payout_history"("payoutId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_payout_attempts_attemptReference_key" ON "driver_payout_attempts"("attemptReference");

-- CreateIndex
CREATE UNIQUE INDEX "driver_payout_attempts_payoutId_attemptNumber_key" ON "driver_payout_attempts"("payoutId", "attemptNumber");

-- CreateIndex
CREATE INDEX "driver_payout_allocations_payoutId_status_idx" ON "driver_payout_allocations"("payoutId", "status");

-- CreateIndex
CREATE INDEX "driver_payout_allocations_earningId_status_idx" ON "driver_payout_allocations"("earningId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "driver_payout_webhook_events_provider_eventId_key" ON "driver_payout_webhook_events"("provider", "eventId");

-- CreateIndex
CREATE INDEX "driver_finance_reconciliation_records_status_check_idx" ON "driver_finance_reconciliation_records"("status", "check");

-- CreateIndex
CREATE INDEX "driver_finance_reconciliation_records_subjectType_subjectId_idx" ON "driver_finance_reconciliation_records"("subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_finance_reports_periodStart_key" ON "driver_finance_reports"("periodStart");

-- AddForeignKey
ALTER TABLE "driver_earnings" ADD CONSTRAINT "driver_earnings_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_earnings" ADD CONSTRAINT "driver_earnings_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_earnings" ADD CONSTRAINT "driver_earnings_earningPolicyId_fkey" FOREIGN KEY ("earningPolicyId") REFERENCES "driver_earning_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_earning_history" ADD CONSTRAINT "driver_earning_history_earningId_fkey" FOREIGN KEY ("earningId") REFERENCES "driver_earnings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_earning_adjustments" ADD CONSTRAINT "driver_earning_adjustments_earningId_fkey" FOREIGN KEY ("earningId") REFERENCES "driver_earnings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_destinations" ADD CONSTRAINT "driver_payout_destinations_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_destination_history" ADD CONSTRAINT "driver_payout_destination_history_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "driver_payout_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payouts" ADD CONSTRAINT "driver_payouts_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payouts" ADD CONSTRAINT "driver_payouts_payoutDestinationId_fkey" FOREIGN KEY ("payoutDestinationId") REFERENCES "driver_payout_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_history" ADD CONSTRAINT "driver_payout_history_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "driver_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_attempts" ADD CONSTRAINT "driver_payout_attempts_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "driver_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_allocations" ADD CONSTRAINT "driver_payout_allocations_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "driver_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_payout_allocations" ADD CONSTRAINT "driver_payout_allocations_earningId_fkey" FOREIGN KEY ("earningId") REFERENCES "driver_earnings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Clearing account for transfers to Drivers. Provisional, like the rest of the chart (Part 18 §26 Q22).
INSERT INTO "ledger_accounts" ("id", "accountCode", "accountName", "accountType", "currency", "status", "description", "updatedAt") VALUES
  (gen_random_uuid()::text, 'DRIVER_PAYOUT_CLEARING', 'Driver Payout Clearing', 'CLEARING', 'EUR', 'ACTIVE', 'Transfers sent to Drivers by the payout provider, awaiting bank reconciliation', now());

-- Money invariants.
ALTER TABLE "driver_earnings"
  ADD CONSTRAINT "driver_earnings_amounts_non_negative"
    CHECK ("grossEligibleAmount" >= 0 AND "platformCommission" >= 0 AND "deductions" >= 0 AND "bonuses" >= 0 AND "tips" >= 0 AND "netEarningAmount" >= 0),
  ADD CONSTRAINT "driver_earnings_adjusted_non_negative" CHECK ("netEarningAmount" + "adjustmentAmount" >= 0);
ALTER TABLE "driver_payouts"
  ADD CONSTRAINT "driver_payouts_requested_positive" CHECK ("requestedAmount" > 0),
  ADD CONSTRAINT "driver_payouts_paid_range" CHECK ("paidAmount" >= 0 AND "paidAmount" <= "requestedAmount");
ALTER TABLE "driver_payout_allocations"
  ADD CONSTRAINT "driver_payout_allocations_non_zero" CHECK ("amount" <> 0);
ALTER TABLE "driver_earning_adjustments"
  ADD CONSTRAINT "driver_earning_adjustments_non_zero" CHECK ("amount" <> 0);
ALTER TABLE "driver_earning_policies"
  ADD CONSTRAINT "driver_earning_policies_dates" CHECK ("effectiveUntil" IS NULL OR "effectiveUntil" >= "effectiveFrom"),
  ADD CONSTRAINT "driver_earning_policies_amounts" CHECK ("commissionValue" >= 0 AND "fixedDeduction" >= 0);

-- Partial unique indexes Prisma cannot express.
CREATE UNIQUE INDEX "driver_earning_policies_one_active" ON "driver_earning_policies" ("policyKey") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "driver_payout_destinations_one_default" ON "driver_payout_destinations" ("driverId") WHERE "isDefault";
CREATE UNIQUE INDEX "driver_payout_destinations_live_account" ON "driver_payout_destinations" ("driverId", "accountFingerprint")
  WHERE "verificationStatus" IN ('PENDING_VERIFICATION', 'VERIFIED', 'SUSPENDED');
CREATE UNIQUE INDEX "driver_payout_allocations_one_active" ON "driver_payout_allocations" ("payoutId", "earningId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "driver_finance_records_one_open" ON "driver_finance_reconciliation_records" ("check", "subjectType", "subjectId")
  WHERE "status" IN ('OPEN', 'ESCALATED');

-- The original calculation can never be rewritten; an earning can never be deleted.
-- `app.ledger_purge` is the test-cleanup switch introduced with the Part 18 ledger.
CREATE OR REPLACE FUNCTION "driver_earnings_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'driver_earnings is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW."earningReference", NEW."driverId", NEW."operatorId", NEW."rideId", NEW."finalFareReference",
      NEW."grossEligibleAmount", NEW."platformCommission", NEW."deductions", NEW."bonuses", NEW."tips",
      NEW."netEarningAmount", NEW."currency", NEW."earningPolicyId", NEW."earningPolicyVersion",
      NEW."earningPolicySnapshot", NEW."calculationBreakdown", NEW."calculatedAt")
     IS DISTINCT FROM
     (OLD."earningReference", OLD."driverId", OLD."operatorId", OLD."rideId", OLD."finalFareReference",
      OLD."grossEligibleAmount", OLD."platformCommission", OLD."deductions", OLD."bonuses", OLD."tips",
      OLD."netEarningAmount", OLD."currency", OLD."earningPolicyId", OLD."earningPolicyVersion",
      OLD."earningPolicySnapshot", OLD."calculationBreakdown", OLD."calculatedAt") THEN
    RAISE EXCEPTION 'The original earning calculation is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_earnings_immutable" BEFORE UPDATE OR DELETE ON "driver_earnings"
  FOR EACH ROW EXECUTE FUNCTION "driver_earnings_guard"();

CREATE OR REPLACE FUNCTION "driver_finance_history_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_earning_history_no_change" BEFORE UPDATE OR DELETE ON "driver_earning_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
CREATE TRIGGER "driver_payout_history_no_change" BEFORE UPDATE OR DELETE ON "driver_payout_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
CREATE TRIGGER "driver_payout_destination_history_no_change" BEFORE UPDATE OR DELETE ON "driver_payout_destination_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();

-- A policy version may be edited only while it is a draft; afterwards only its life cycle moves.
CREATE OR REPLACE FUNCTION "driver_earning_policies_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'driver_earning_policies is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" <> 'DRAFT' AND
     (to_jsonb(NEW) - ARRAY['status', 'effectiveUntil', 'updatedById', 'updatedAt'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'effectiveUntil', 'updatedById', 'updatedAt']) THEN
    RAISE EXCEPTION 'A published earning policy version is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_earning_policies_immutable" BEFORE UPDATE OR DELETE ON "driver_earning_policies"
  FOR EACH ROW EXECUTE FUNCTION "driver_earning_policies_guard"();
