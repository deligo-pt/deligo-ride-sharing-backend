-- CreateEnum
CREATE TYPE "CancellationSource" AS ENUM ('CUSTOMER', 'DRIVER', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "RideCancellationStatus" AS ENUM ('PENDING_APPROVAL', 'COMPLETED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CancellationPolicyScenario" AS ENUM ('CANCELLATION', 'CUSTOMER_NO_SHOW', 'DRIVER_NO_SHOW', 'EMERGENCY_TERMINATION');

-- CreateEnum
CREATE TYPE "CancellationFeeType" AS ENUM ('FIXED_AMOUNT', 'PERCENTAGE_OF_ESTIMATED_FARE', 'PERCENTAGE_OF_FINAL_FARE', 'TIME_BASED', 'DISTANCE_BASED', 'NO_FEE');

-- CreateEnum
CREATE TYPE "CancellationFeePayer" AS ENUM ('CUSTOMER', 'DRIVER');

-- CreateEnum
CREATE TYPE "CancellationFeeStatus" AS ENUM ('NOT_APPLICABLE', 'PENDING', 'COLLECTED', 'PARTIALLY_COLLECTED', 'OUTSTANDING', 'WAIVED', 'REQUIRES_REVIEW');

-- CreateEnum
CREATE TYPE "RefundMethod" AS ENUM ('PAYMENT_GATEWAY', 'WALLET');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REQUIRES_REVIEW');

-- CreateEnum
CREATE TYPE "RefundApprovalStatus" AS ENUM ('NOT_REQUIRED', 'AWAITING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "RideNoShowType" AS ENUM ('CUSTOMER_NO_SHOW', 'DRIVER_NO_SHOW');

-- CreateEnum
CREATE TYPE "RideNoShowStatus" AS ENUM ('RECORDED', 'CONFIRMED', 'REJECTED');

-- CreateEnum
CREATE TYPE "RefundDisputeType" AS ENUM ('CANCELLATION_FEE', 'NO_SHOW_DECISION', 'CANCELLATION_ATTRIBUTION', 'EARNING_ADJUSTMENT', 'REVENUE_ADJUSTMENT', 'REFUND_AMOUNT', 'REFUND_NOT_RECEIVED', 'DUPLICATE_CHARGE_OR_REFUND');

-- CreateEnum
CREATE TYPE "RefundDisputeStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "RefundDisputeDecision" AS ENUM ('FEE_REVERSAL', 'ADDITIONAL_REFUND', 'REFUND_REJECTION', 'DRIVER_EARNING_ADJUSTMENT', 'OPERATOR_REVENUE_ADJUSTMENT', 'NO_CHANGE');

-- CreateEnum
CREATE TYPE "CancellationAdjustmentTarget" AS ENUM ('DRIVER_EARNING', 'OPERATOR_REVENUE');

-- CreateEnum
CREATE TYPE "CancellationAdjustmentStatus" AS ENUM ('PENDING', 'DELIVERED', 'REQUIRES_REVIEW');

-- CreateTable
CREATE TABLE "cancellation_policies" (
    "id" TEXT NOT NULL,
    "policyKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "scenario" "CancellationPolicyScenario" NOT NULL DEFAULT 'CANCELLATION',
    "applicableActor" "CancellationSource" NOT NULL,
    "applicableRideStatuses" "RideStatus"[],
    "applicableRideTypes" TEXT[],
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "cancellationAllowed" BOOLEAN NOT NULL DEFAULT true,
    "refundApplicable" BOOLEAN NOT NULL DEFAULT true,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "feeCalculationType" "CancellationFeeType" NOT NULL,
    "feeAmount" DECIMAL(12,4),
    "feePayer" "CancellationFeePayer" NOT NULL DEFAULT 'CUSTOMER',
    "allocation" JSONB,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "waitingPeriodSeconds" INTEGER,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cancellation_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_cancellations" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "initiatedByUserId" TEXT,
    "initiatedByRole" TEXT NOT NULL,
    "cancellationSource" "CancellationSource" NOT NULL,
    "cancellationReason" TEXT NOT NULL,
    "correctedReason" TEXT,
    "cancellationDescription" TEXT,
    "internalNote" TEXT,
    "status" "RideCancellationStatus" NOT NULL DEFAULT 'COMPLETED',
    "rideStatusAtCancellation" "RideStatus" NOT NULL,
    "rideTransitionId" TEXT,
    "approvalReference" TEXT,
    "authorizedByUserId" TEXT,
    "cancellationPolicyId" TEXT,
    "policyVersion" INTEGER,
    "policySnapshot" JSONB,
    "refundApplicable" BOOLEAN NOT NULL DEFAULT true,
    "cancellationFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "feeCurrency" TEXT NOT NULL DEFAULT 'EUR',
    "feeStatus" "CancellationFeeStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "authorizedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cancellation_fees" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "cancellationId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "feeAmount" DECIMAL(12,2) NOT NULL,
    "adjustedAmount" DECIMAL(12,2) NOT NULL,
    "collectedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "feePayer" "CancellationFeePayer" NOT NULL,
    "calculationType" "CancellationFeeType" NOT NULL,
    "calculationBreakdown" JSONB NOT NULL,
    "allocationSnapshot" JSONB NOT NULL,
    "collectionStatus" "CancellationFeeStatus" NOT NULL,
    "paymentReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cancellation_fees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cancellation_history" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "cancellationId" TEXT,
    "action" TEXT NOT NULL,
    "previousStatus" TEXT,
    "newStatus" TEXT,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cancellation_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" TEXT NOT NULL,
    "refundReference" TEXT NOT NULL,
    "requestReference" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "paymentId" TEXT,
    "customerId" TEXT NOT NULL,
    "cancellationId" TEXT,
    "refundAmount" DECIMAL(12,2) NOT NULL,
    "approvedAmount" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "refundMethod" "RefundMethod" NOT NULL,
    "refundReason" TEXT NOT NULL,
    "description" TEXT,
    "refundStatus" "RefundStatus" NOT NULL DEFAULT 'PENDING',
    "approvalStatus" "RefundApprovalStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "originalPaymentReference" TEXT NOT NULL,
    "originalWalletTransactionId" TEXT,
    "gatewayRefundReference" TEXT,
    "walletTransactionId" TEXT,
    "initiatedBy" TEXT,
    "initiatedByRole" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalReason" TEXT,
    "approvalRequestId" TEXT,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "eligibilitySnapshot" JSONB NOT NULL,
    "refundCalculationSnapshot" JSONB NOT NULL,
    "notifiedStatus" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_attempts" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestStatus" TEXT NOT NULL,
    "responseStatus" TEXT,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "sanitizedProviderResponse" JSONB,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "refund_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_history" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" "RefundStatus",
    "newStatus" "RefundStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refund_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_no_shows" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "cancellationId" TEXT,
    "reportedBy" TEXT,
    "reportedAgainst" TEXT NOT NULL,
    "noShowType" "RideNoShowType" NOT NULL,
    "evidence" JSONB NOT NULL,
    "waitingStartedAt" TIMESTAMP(3),
    "waitingEndedAt" TIMESTAMP(3),
    "status" "RideNoShowStatus" NOT NULL DEFAULT 'RECORDED',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_no_shows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_disputes" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "cancellationId" TEXT,
    "refundId" TEXT,
    "submittedBy" TEXT NOT NULL,
    "submittedByRole" TEXT NOT NULL,
    "disputeReason" "RefundDisputeType" NOT NULL,
    "description" TEXT NOT NULL,
    "evidence" JSONB,
    "status" "RefundDisputeStatus" NOT NULL DEFAULT 'OPEN',
    "reviewedBy" TEXT,
    "reviewDecision" "RefundDisputeDecision",
    "reviewReason" TEXT,
    "resolutionReference" JSONB,
    "escalatedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "refund_disputes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cancellation_adjustment_instructions" (
    "id" TEXT NOT NULL,
    "cancellationId" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "target" "CancellationAdjustmentTarget" NOT NULL,
    "beneficiaryId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "policyReference" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "CancellationAdjustmentStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "resultReference" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cancellation_adjustment_instructions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cancellation_policies_isActive_scenario_applicableActor_eff_idx" ON "cancellation_policies"("isActive", "scenario", "applicableActor", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "cancellation_policies_policyKey_version_key" ON "cancellation_policies"("policyKey", "version");

-- CreateIndex
CREATE INDEX "ride_cancellations_rideId_createdAt_idx" ON "ride_cancellations"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "ride_cancellations_status_createdAt_idx" ON "ride_cancellations"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ride_cancellations_cancellationSource_createdAt_idx" ON "ride_cancellations"("cancellationSource", "createdAt");

-- CreateIndex
CREATE INDEX "ride_cancellations_initiatedByUserId_createdAt_idx" ON "ride_cancellations"("initiatedByUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "cancellation_fees_cancellationId_key" ON "cancellation_fees"("cancellationId");

-- CreateIndex
CREATE UNIQUE INDEX "cancellation_fees_idempotencyKey_key" ON "cancellation_fees"("idempotencyKey");

-- CreateIndex
CREATE INDEX "cancellation_fees_rideId_idx" ON "cancellation_fees"("rideId");

-- CreateIndex
CREATE INDEX "cancellation_fees_collectionStatus_createdAt_idx" ON "cancellation_fees"("collectionStatus", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "cancellation_history_idempotencyKey_key" ON "cancellation_history"("idempotencyKey");

-- CreateIndex
CREATE INDEX "cancellation_history_rideId_createdAt_idx" ON "cancellation_history"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "cancellation_history_cancellationId_createdAt_idx" ON "cancellation_history"("cancellationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_refundReference_key" ON "refunds"("refundReference");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_walletTransactionId_key" ON "refunds"("walletTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_idempotencyKey_key" ON "refunds"("idempotencyKey");

-- CreateIndex
CREATE INDEX "refunds_customerId_createdAt_idx" ON "refunds"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "refunds_rideId_createdAt_idx" ON "refunds"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "refunds_paymentId_idx" ON "refunds"("paymentId");

-- CreateIndex
CREATE INDEX "refunds_requestReference_idx" ON "refunds"("requestReference");

-- CreateIndex
CREATE INDEX "refunds_refundStatus_updatedAt_idx" ON "refunds"("refundStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "refunds_approvalStatus_createdAt_idx" ON "refunds"("approvalStatus", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "refund_attempts_idempotencyKey_key" ON "refund_attempts"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "refund_attempts_refundId_attemptNumber_key" ON "refund_attempts"("refundId", "attemptNumber");

-- CreateIndex
CREATE INDEX "refund_history_refundId_createdAt_idx" ON "refund_history"("refundId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ride_no_shows_cancellationId_key" ON "ride_no_shows"("cancellationId");

-- CreateIndex
CREATE INDEX "ride_no_shows_status_createdAt_idx" ON "ride_no_shows"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ride_no_shows_reportedAgainst_createdAt_idx" ON "ride_no_shows"("reportedAgainst", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ride_no_shows_rideId_noShowType_reportedAgainst_key" ON "ride_no_shows"("rideId", "noShowType", "reportedAgainst");

-- CreateIndex
CREATE INDEX "refund_disputes_status_createdAt_idx" ON "refund_disputes"("status", "createdAt");

-- CreateIndex
CREATE INDEX "refund_disputes_submittedBy_createdAt_idx" ON "refund_disputes"("submittedBy", "createdAt");

-- CreateIndex
CREATE INDEX "refund_disputes_rideId_idx" ON "refund_disputes"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "cancellation_adjustment_instructions_idempotencyKey_key" ON "cancellation_adjustment_instructions"("idempotencyKey");

-- CreateIndex
CREATE INDEX "cancellation_adjustment_instructions_status_createdAt_idx" ON "cancellation_adjustment_instructions"("status", "createdAt");

-- CreateIndex
CREATE INDEX "cancellation_adjustment_instructions_rideId_idx" ON "cancellation_adjustment_instructions"("rideId");

-- AddForeignKey
ALTER TABLE "ride_cancellations" ADD CONSTRAINT "ride_cancellations_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_cancellations" ADD CONSTRAINT "ride_cancellations_cancellationPolicyId_fkey" FOREIGN KEY ("cancellationPolicyId") REFERENCES "cancellation_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_fees" ADD CONSTRAINT "cancellation_fees_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "ride_cancellations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_fees" ADD CONSTRAINT "cancellation_fees_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "cancellation_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_history" ADD CONSTRAINT "cancellation_history_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "ride_cancellations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_history" ADD CONSTRAINT "refund_history_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_no_shows" ADD CONSTRAINT "ride_no_shows_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_no_shows" ADD CONSTRAINT "ride_no_shows_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "ride_cancellations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_disputes" ADD CONSTRAINT "refund_disputes_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_disputes" ADD CONSTRAINT "refund_disputes_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "ride_cancellations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_disputes" ADD CONSTRAINT "refund_disputes_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_adjustment_instructions" ADD CONSTRAINT "cancellation_adjustment_instructions_cancellationId_fkey" FOREIGN KEY ("cancellationId") REFERENCES "ride_cancellations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Part 21 rules Prisma cannot express.
ALTER TABLE "cancellation_policies"
  ADD CONSTRAINT "cancellation_policies_dates" CHECK ("effectiveUntil" IS NULL OR "effectiveUntil" > "effectiveFrom"),
  ADD CONSTRAINT "cancellation_policies_waiting" CHECK ("waitingPeriodSeconds" IS NULL OR "waitingPeriodSeconds" >= 0),
  ADD CONSTRAINT "cancellation_policies_fee" CHECK (
    ("feeCalculationType" = 'NO_FEE' AND "feeAmount" IS NULL)
    OR ("feeCalculationType" <> 'NO_FEE' AND "feeAmount" > 0
      AND ("feeCalculationType" NOT IN ('PERCENTAGE_OF_ESTIMATED_FARE', 'PERCENTAGE_OF_FINAL_FARE') OR "feeAmount" <= 100)));
ALTER TABLE "ride_cancellations"
  ADD CONSTRAINT "ride_cancellations_fee_non_negative" CHECK ("cancellationFee" >= 0);
ALTER TABLE "cancellation_fees"
  ADD CONSTRAINT "cancellation_fees_amounts" CHECK (
    "feeAmount" >= 0 AND "adjustedAmount" >= 0 AND "adjustedAmount" <= "feeAmount"
    AND "collectedAmount" >= 0 AND "collectedAmount" <= "feeAmount");
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_amount_positive" CHECK ("refundAmount" > 0),
  ADD CONSTRAINT "refunds_approved_amount" CHECK ("approvedAmount" IS NULL OR ("approvedAmount" > 0 AND "approvedAmount" <= "refundAmount")),
  ADD CONSTRAINT "refunds_source" CHECK ("paymentId" IS NOT NULL OR "originalWalletTransactionId" IS NOT NULL),
  ADD CONSTRAINT "refunds_executed_only_when_approved" CHECK (
    "approvalStatus" IN ('NOT_REQUIRED', 'APPROVED') OR "refundStatus" IN ('PENDING', 'CANCELLED')),
  ADD CONSTRAINT "refunds_two_people" CHECK ("approvedBy" IS NULL OR "approvedBy" IS DISTINCT FROM "initiatedBy");
ALTER TABLE "cancellation_adjustment_instructions"
  ADD CONSTRAINT "cancellation_adjustment_instructions_amount" CHECK ("amount" > 0);

-- One live cancellation per Ride, and one active version of a policy.
CREATE UNIQUE INDEX "ride_cancellations_one_per_ride" ON "ride_cancellations" ("rideId") WHERE "status" <> 'REJECTED';
CREATE UNIQUE INDEX "cancellation_policies_one_active" ON "cancellation_policies" ("policyKey") WHERE "isActive";
-- One open dispute per person, subject and reason.
CREATE UNIQUE INDEX "refund_disputes_one_open" ON "refund_disputes"
  ("submittedBy", "rideId", "disputeReason", (COALESCE("refundId", ''))) WHERE "status" = 'OPEN';

-- A policy version keeps its rules, so an old cancellation can always be explained.
CREATE OR REPLACE FUNCTION "cancellation_policies_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['isActive', 'effectiveUntil', 'updatedBy', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'cancellation_policies is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'A cancellation policy version is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cancellation_policies_immutable" BEFORE UPDATE OR DELETE ON "cancellation_policies"
  FOR EACH ROW EXECUTE FUNCTION "cancellation_policies_guard"();

-- The original reason, policy snapshot and Ride state are never rewritten.
CREATE OR REPLACE FUNCTION "ride_cancellations_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['status', 'correctedReason', 'internalNote', 'rideTransitionId', 'approvalReference', 'authorizedByUserId', 'cancellationPolicyId', 'policyVersion', 'policySnapshot', 'refundApplicable', 'cancellationFee', 'feeCurrency', 'feeStatus', 'rideStatusAtCancellation', 'authorizedAt', 'cancelledAt', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ride_cancellations is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Once the Ride is cancelled the policy and the Ride state are fixed as well.
  IF OLD."status" = 'COMPLETED' THEN
    mutable := ARRAY['correctedReason', 'feeStatus', 'updatedAt'];
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The original cancellation is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ride_cancellations_immutable" BEFORE UPDATE OR DELETE ON "ride_cancellations"
  FOR EACH ROW EXECUTE FUNCTION "ride_cancellations_guard"();

CREATE OR REPLACE FUNCTION "cancellation_fees_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['adjustedAmount', 'collectedAmount', 'collectionStatus', 'paymentReference', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'cancellation_fees is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The cancellation fee calculation is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cancellation_fees_immutable" BEFORE UPDATE OR DELETE ON "cancellation_fees"
  FOR EACH ROW EXECUTE FUNCTION "cancellation_fees_guard"();

CREATE OR REPLACE FUNCTION "refunds_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['refundStatus', 'approvalStatus', 'version', 'approvedAmount', 'gatewayRefundReference', 'walletTransactionId', 'approvedBy', 'approvedAt', 'approvalReason', 'approvalRequestId', 'failureCode', 'failureReason', 'notifiedStatus', 'processedAt', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'refunds is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The refund request is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "refunds_immutable" BEFORE UPDATE OR DELETE ON "refunds"
  FOR EACH ROW EXECUTE FUNCTION "refunds_guard"();

CREATE OR REPLACE FUNCTION "ride_no_shows_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['cancellationId', 'status', 'reviewedBy', 'reviewedAt', 'reviewReason', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ride_no_shows is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The original no-show report is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ride_no_shows_immutable" BEFORE UPDATE OR DELETE ON "ride_no_shows"
  FOR EACH ROW EXECUTE FUNCTION "ride_no_shows_guard"();

CREATE OR REPLACE FUNCTION "refund_disputes_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['status', 'reviewedBy', 'reviewDecision', 'reviewReason', 'resolutionReference', 'escalatedAt', 'resolvedAt', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'refund_disputes is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The original dispute is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "refund_disputes_immutable" BEFORE UPDATE OR DELETE ON "refund_disputes"
  FOR EACH ROW EXECUTE FUNCTION "refund_disputes_guard"();

-- `driver_finance_history_guard` (Part 19) is generic: it refuses every update and delete.
CREATE TRIGGER "cancellation_history_no_change" BEFORE UPDATE OR DELETE ON "cancellation_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
CREATE TRIGGER "refund_history_no_change" BEFORE UPDATE OR DELETE ON "refund_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
