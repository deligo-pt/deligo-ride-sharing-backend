-- Part 20 — Operator Revenue & Settlement. Additive.

-- CreateEnum
CREATE TYPE "OperatorAgreementType" AS ENUM ('COMMISSION_BASED', 'FIXED_FEE', 'REVENUE_SHARE', 'HYBRID', 'CUSTOM');

-- CreateEnum
CREATE TYPE "OperatorRevenueModel" AS ENUM ('ELIGIBLE_FARE', 'ELIGIBLE_FARE_LESS_DRIVER_EARNING');

-- CreateEnum
CREATE TYPE "OperatorCommissionType" AS ENUM ('PERCENTAGE', 'FIXED', 'NONE');

-- CreateEnum
CREATE TYPE "OperatorShareType" AS ENUM ('PERCENTAGE', 'FIXED', 'REMAINDER');

-- CreateEnum
CREATE TYPE "OperatorAgreementStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'EXPIRED', 'SUSPENDED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "OperatorRevenueStatus" AS ENUM ('PENDING', 'PROCESSING', 'CONFIRMED', 'AVAILABLE_FOR_SETTLEMENT', 'ON_HOLD', 'PARTIALLY_SETTLED', 'SETTLED', 'REVERSED', 'ADJUSTED');

-- CreateEnum
CREATE TYPE "OperatorIssueStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "OperatorPayableTransactionType" AS ENUM ('REVENUE', 'ADJUSTMENT', 'REFUND_ADJUSTMENT', 'CHARGEBACK_ADJUSTMENT', 'SETTLEMENT', 'SETTLEMENT_REVERSAL');

-- CreateEnum
CREATE TYPE "OperatorPayableDirection" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "OperatorSettlementFrequency" AS ENUM ('DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'CONTRACT_SPECIFIC');

-- CreateEnum
CREATE TYPE "OperatorSettlementPeriodStatus" AS ENUM ('PENDING', 'SETTLED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "OperatorSettlementStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED', 'REQUIRES_REVIEW');

-- CreateEnum
CREATE TYPE "OperatorSettlementAllocationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "OperatorSettlementAttemptStatus" AS ENUM ('INITIATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN');

-- CreateEnum
CREATE TYPE "OperatorAdjustmentType" AS ENUM ('BONUS', 'INCENTIVE', 'COMMERCIAL_CREDIT', 'CORRECTION_CREDIT', 'CORRECTION_DEBIT', 'PENALTY', 'DEDUCTION', 'REFUND', 'CHARGEBACK', 'REVENUE_REVERSAL', 'SETTLEMENT_REVERSAL');

-- CreateEnum
CREATE TYPE "OperatorAdjustmentStatus" AS ENUM ('PENDING_APPROVAL', 'APPLIED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OperatorDestinationType" AS ENUM ('BANK_TRANSFER', 'PROVIDER_ACCOUNT');

-- CreateEnum
CREATE TYPE "OperatorDestinationStatus" AS ENUM ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "OperatorHoldType" AS ENUM ('FINANCIAL', 'CONTRACTUAL', 'COMPLIANCE', 'DISPUTE', 'OPERATIONAL');

-- CreateEnum
CREATE TYPE "OperatorHoldStatus" AS ENUM ('ACTIVE', 'RELEASED');

-- CreateEnum
CREATE TYPE "OperatorChargebackStage" AS ENUM ('OPENED', 'UNDER_REVIEW', 'WON', 'LOST', 'REVERSED', 'FINAL_ALLOCATION');

-- CreateEnum
CREATE TYPE "OperatorFinanceCheck" AS ENUM ('MISSING_LEDGER_POSTING', 'LEDGER_AMOUNT_MISMATCH', 'PAYABLE_BALANCE_MISMATCH', 'ADJUSTMENT_MISMATCH', 'SETTLEMENT_LEDGER_MISMATCH', 'STALE_RESERVATION', 'UNCERTAIN_SETTLEMENT', 'REFUND_REVIEW_REQUIRED', 'CHARGEBACK_REVIEW_REQUIRED');

-- CreateEnum
CREATE TYPE "OperatorFinanceRecordStatus" AS ENUM ('OPEN', 'RESOLVED', 'ESCALATED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

ALTER TYPE "FleetManagerPermission" ADD VALUE 'OPERATOR_FINANCE_VIEW';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'OPERATOR_SETTLEMENT_VIEW';

-- AlterEnum
ALTER TYPE "MakerCheckerActionType" ADD VALUE 'OPERATOR_AGREEMENT_APPROVAL';

-- CreateTable
CREATE TABLE "operator_commercial_agreements" (
    "id" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "operatorId" TEXT NOT NULL,
    "agreementName" TEXT NOT NULL,
    "agreementType" "OperatorAgreementType" NOT NULL,
    "revenueModel" "OperatorRevenueModel" NOT NULL,
    "platformCommissionType" "OperatorCommissionType" NOT NULL,
    "platformCommissionValue" DECIMAL(12,4),
    "operatorShareType" "OperatorShareType" NOT NULL,
    "operatorShareValue" DECIMAL(12,4),
    "fixedServiceFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "eligibleFareComponents" TEXT[],
    "excludeIncludedTax" BOOLEAN NOT NULL DEFAULT true,
    "applicableRideTypes" TEXT[],
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "agreementStatus" "OperatorAgreementStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "updatedBy" TEXT NOT NULL,
    "suspendedBy" TEXT,
    "terminatedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "terminatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_commercial_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_revenues" (
    "id" TEXT NOT NULL,
    "revenueReference" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "rideReference" TEXT NOT NULL,
    "rideCompletedAt" TIMESTAMP(3) NOT NULL,
    "paymentId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "grossEligibleAmount" DECIMAL(12,2) NOT NULL,
    "driverEarningAmount" DECIMAL(12,2),
    "platformCommission" DECIMAL(12,2) NOT NULL,
    "deductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "operatorRevenue" DECIMAL(12,2) NOT NULL,
    "adjustments" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "settledAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reservedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "revenueStatus" "OperatorRevenueStatus" NOT NULL DEFAULT 'PENDING',
    "heldFromStatus" "OperatorRevenueStatus",
    "version" INTEGER NOT NULL DEFAULT 0,
    "commercialAgreementId" TEXT NOT NULL,
    "agreementVersion" INTEGER NOT NULL,
    "agreementSnapshot" JSONB NOT NULL,
    "fareSnapshot" JSONB NOT NULL,
    "driverEarningSnapshot" JSONB,
    "calculationBreakdown" JSONB NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "availableAt" TIMESTAMP(3),
    "ledgerPostedAt" TIMESTAMP(3),
    "ledgerTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_revenues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_revenue_issues" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "operatorId" TEXT,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "sourceReferences" JSONB NOT NULL,
    "status" "OperatorIssueStatus" NOT NULL DEFAULT 'OPEN',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "operator_revenue_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_payable_transactions" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "operatorRevenueId" TEXT,
    "transactionType" "OperatorPayableTransactionType" NOT NULL,
    "direction" "OperatorPayableDirection" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "description" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "ledgerTransactionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_payable_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_configurations" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "settlementFrequency" "OperatorSettlementFrequency" NOT NULL,
    "settlementDay" INTEGER,
    "minimumSettlementAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "automaticSettlement" BOOLEAN NOT NULL DEFAULT false,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlement_configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_periods" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "configurationId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "OperatorSettlementPeriodStatus" NOT NULL DEFAULT 'PENDING',
    "settlementId" TEXT,
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlement_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlements" (
    "id" TEXT NOT NULL,
    "settlementReference" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "settlementPeriodStart" TIMESTAMP(3) NOT NULL,
    "settlementPeriodEnd" TIMESTAMP(3) NOT NULL,
    "grossRevenue" DECIMAL(12,2) NOT NULL,
    "platformCommission" DECIMAL(12,2) NOT NULL,
    "deductions" DECIMAL(12,2) NOT NULL,
    "adjustments" DECIMAL(12,2) NOT NULL,
    "previousOutstandingBalance" DECIMAL(12,2) NOT NULL,
    "settlementAmount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "settlementStatus" "OperatorSettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 0,
    "payoutDestinationId" TEXT NOT NULL,
    "destinationSnapshot" JSONB NOT NULL,
    "calculationSnapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "failureCode" TEXT,
    "failureReason" TEXT,
    "reviewReason" TEXT,
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "notifiedStatus" "OperatorSettlementStatus",
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_allocations" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "operatorRevenueId" TEXT,
    "adjustmentId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "OperatorSettlementAllocationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "operator_settlement_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_adjustments" (
    "id" TEXT NOT NULL,
    "adjustmentReference" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "settlementId" TEXT,
    "operatorRevenueId" TEXT,
    "adjustmentType" "OperatorAdjustmentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "reference" TEXT,
    "status" "OperatorAdjustmentStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "settledAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reservedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "ledgerPostedAt" TIMESTAMP(3),
    "ledgerTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlement_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_destinations" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "destinationType" "OperatorDestinationType" NOT NULL DEFAULT 'BANK_TRANSFER',
    "accountHolderName" TEXT NOT NULL,
    "legalEntityName" TEXT,
    "bankName" TEXT,
    "encryptedAccountDetails" TEXT NOT NULL,
    "maskedAccountDetails" TEXT NOT NULL,
    "accountFingerprint" TEXT NOT NULL,
    "providerAccountReference" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "verificationStatus" "OperatorDestinationStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "statusReason" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlement_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_history" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" "OperatorSettlementStatus",
    "newStatus" "OperatorSettlementStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_settlement_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_finance_history" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousStatus" TEXT,
    "newStatus" TEXT,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_finance_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_attempts" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestStatus" "OperatorSettlementAttemptStatus" NOT NULL DEFAULT 'INITIATED',
    "responseStatus" "OperatorSettlementAttemptStatus",
    "failureCode" TEXT,
    "failureReason" TEXT,
    "sanitizedProviderResponse" JSONB,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_settlement_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_settlement_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "settlementId" TEXT,
    "outcome" TEXT NOT NULL,
    "sanitizedPayload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_settlement_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_financial_holds" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "holdType" "OperatorHoldType" NOT NULL,
    "amount" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "reason" TEXT NOT NULL,
    "status" "OperatorHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "operatorRevenueId" TEXT,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "createdBy" TEXT,
    "approvedBy" TEXT,
    "releasedBy" TEXT,
    "releaseReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "operator_financial_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_chargeback_cases" (
    "id" TEXT NOT NULL,
    "disputeReference" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "operatorRevenueId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "stage" "OperatorChargebackStage" NOT NULL DEFAULT 'OPENED',
    "allocatedAmount" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_chargeback_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_finance_reconciliation_records" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "check" "OperatorFinanceCheck" NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "expectedValue" TEXT,
    "actualValue" TEXT,
    "status" "OperatorFinanceRecordStatus" NOT NULL DEFAULT 'OPEN',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "escalatedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "operator_finance_reconciliation_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_finance_reports" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_finance_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "operator_commercial_agreements_operatorId_agreementStatus_e_idx" ON "operator_commercial_agreements"("operatorId", "agreementStatus", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "operator_commercial_agreements_agreementKey_version_key" ON "operator_commercial_agreements"("agreementKey", "version");

-- CreateIndex
CREATE UNIQUE INDEX "operator_revenues_revenueReference_key" ON "operator_revenues"("revenueReference");

-- CreateIndex
CREATE UNIQUE INDEX "operator_revenues_idempotencyKey_key" ON "operator_revenues"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "operator_revenues_rideId_key" ON "operator_revenues"("rideId");

-- CreateIndex
CREATE INDEX "operator_revenues_operatorId_revenueStatus_rideCompletedAt_idx" ON "operator_revenues"("operatorId", "revenueStatus", "rideCompletedAt");

-- CreateIndex
CREATE INDEX "operator_revenues_operatorId_rideCompletedAt_idx" ON "operator_revenues"("operatorId", "rideCompletedAt");

-- CreateIndex
CREATE INDEX "operator_revenues_driverId_rideCompletedAt_idx" ON "operator_revenues"("driverId", "rideCompletedAt");

-- CreateIndex
CREATE INDEX "operator_revenues_paymentId_idx" ON "operator_revenues"("paymentId");

-- CreateIndex
CREATE INDEX "operator_revenues_commercialAgreementId_idx" ON "operator_revenues"("commercialAgreementId");

-- CreateIndex
CREATE INDEX "operator_revenues_revenueStatus_confirmedAt_idx" ON "operator_revenues"("revenueStatus", "confirmedAt");

-- CreateIndex
CREATE UNIQUE INDEX "operator_revenue_issues_rideId_key" ON "operator_revenue_issues"("rideId");

-- CreateIndex
CREATE INDEX "operator_revenue_issues_status_lastSeenAt_idx" ON "operator_revenue_issues"("status", "lastSeenAt");

-- CreateIndex
CREATE INDEX "operator_revenue_issues_operatorId_status_idx" ON "operator_revenue_issues"("operatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "operator_payable_transactions_idempotencyKey_key" ON "operator_payable_transactions"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "operator_payable_transactions_ledgerTransactionId_key" ON "operator_payable_transactions"("ledgerTransactionId");

-- CreateIndex
CREATE INDEX "operator_payable_transactions_operatorId_createdAt_idx" ON "operator_payable_transactions"("operatorId", "createdAt");

-- CreateIndex
CREATE INDEX "operator_payable_transactions_operatorId_transactionType_cr_idx" ON "operator_payable_transactions"("operatorId", "transactionType", "createdAt");

-- CreateIndex
CREATE INDEX "operator_payable_transactions_referenceType_referenceId_idx" ON "operator_payable_transactions"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "operator_settlement_configurations_operatorId_isActive_effe_idx" ON "operator_settlement_configurations"("operatorId", "isActive", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_periods_settlementId_key" ON "operator_settlement_periods"("settlementId");

-- CreateIndex
CREATE INDEX "operator_settlement_periods_status_periodEnd_idx" ON "operator_settlement_periods"("status", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_periods_operatorId_periodEnd_key" ON "operator_settlement_periods"("operatorId", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlements_settlementReference_key" ON "operator_settlements"("settlementReference");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlements_idempotencyKey_key" ON "operator_settlements"("idempotencyKey");

-- CreateIndex
CREATE INDEX "operator_settlements_operatorId_requestedAt_idx" ON "operator_settlements"("operatorId", "requestedAt");

-- CreateIndex
CREATE INDEX "operator_settlements_operatorId_settlementStatus_idx" ON "operator_settlements"("operatorId", "settlementStatus");

-- CreateIndex
CREATE INDEX "operator_settlements_settlementStatus_updatedAt_idx" ON "operator_settlements"("settlementStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "operator_settlement_allocations_settlementId_status_idx" ON "operator_settlement_allocations"("settlementId", "status");

-- CreateIndex
CREATE INDEX "operator_settlement_allocations_operatorRevenueId_status_idx" ON "operator_settlement_allocations"("operatorRevenueId", "status");

-- CreateIndex
CREATE INDEX "operator_settlement_allocations_adjustmentId_status_idx" ON "operator_settlement_allocations"("adjustmentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_adjustments_adjustmentReference_key" ON "operator_settlement_adjustments"("adjustmentReference");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_adjustments_idempotencyKey_key" ON "operator_settlement_adjustments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "operator_settlement_adjustments_operatorId_createdAt_idx" ON "operator_settlement_adjustments"("operatorId", "createdAt");

-- CreateIndex
CREATE INDEX "operator_settlement_adjustments_operatorRevenueId_status_idx" ON "operator_settlement_adjustments"("operatorRevenueId", "status");

-- CreateIndex
CREATE INDEX "operator_settlement_adjustments_settlementId_idx" ON "operator_settlement_adjustments"("settlementId");

-- CreateIndex
CREATE INDEX "operator_settlement_destinations_operatorId_verificationSta_idx" ON "operator_settlement_destinations"("operatorId", "verificationStatus");

-- CreateIndex
CREATE INDEX "operator_settlement_history_settlementId_createdAt_idx" ON "operator_settlement_history"("settlementId", "createdAt");

-- CreateIndex
CREATE INDEX "operator_finance_history_subjectType_subjectId_createdAt_idx" ON "operator_finance_history"("subjectType", "subjectId", "createdAt");

-- CreateIndex
CREATE INDEX "operator_finance_history_operatorId_createdAt_idx" ON "operator_finance_history"("operatorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_attempts_settlementId_attemptNumber_key" ON "operator_settlement_attempts"("settlementId", "attemptNumber");

-- CreateIndex
CREATE INDEX "operator_settlement_webhook_events_settlementId_idx" ON "operator_settlement_webhook_events"("settlementId");

-- CreateIndex
CREATE UNIQUE INDEX "operator_settlement_webhook_events_provider_eventId_key" ON "operator_settlement_webhook_events"("provider", "eventId");

-- CreateIndex
CREATE INDEX "operator_financial_holds_operatorId_status_idx" ON "operator_financial_holds"("operatorId", "status");

-- CreateIndex
CREATE INDEX "operator_financial_holds_operatorRevenueId_status_idx" ON "operator_financial_holds"("operatorRevenueId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "operator_chargeback_cases_disputeReference_key" ON "operator_chargeback_cases"("disputeReference");

-- CreateIndex
CREATE INDEX "operator_chargeback_cases_operatorId_stage_idx" ON "operator_chargeback_cases"("operatorId", "stage");

-- CreateIndex
CREATE INDEX "operator_chargeback_cases_operatorRevenueId_idx" ON "operator_chargeback_cases"("operatorRevenueId");

-- CreateIndex
CREATE INDEX "operator_finance_reconciliation_records_operatorId_status_idx" ON "operator_finance_reconciliation_records"("operatorId", "status");

-- CreateIndex
CREATE INDEX "operator_finance_reconciliation_records_status_check_idx" ON "operator_finance_reconciliation_records"("status", "check");

-- CreateIndex
CREATE UNIQUE INDEX "operator_finance_reports_operatorId_periodStart_key" ON "operator_finance_reports"("operatorId", "periodStart");

-- AddForeignKey
ALTER TABLE "operator_commercial_agreements" ADD CONSTRAINT "operator_commercial_agreements_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_revenues" ADD CONSTRAINT "operator_revenues_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_revenues" ADD CONSTRAINT "operator_revenues_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_revenues" ADD CONSTRAINT "operator_revenues_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_revenues" ADD CONSTRAINT "operator_revenues_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_revenues" ADD CONSTRAINT "operator_revenues_commercialAgreementId_fkey" FOREIGN KEY ("commercialAgreementId") REFERENCES "operator_commercial_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_payable_transactions" ADD CONSTRAINT "operator_payable_transactions_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_payable_transactions" ADD CONSTRAINT "operator_payable_transactions_operatorRevenueId_fkey" FOREIGN KEY ("operatorRevenueId") REFERENCES "operator_revenues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_configurations" ADD CONSTRAINT "operator_settlement_configurations_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_periods" ADD CONSTRAINT "operator_settlement_periods_configurationId_fkey" FOREIGN KEY ("configurationId") REFERENCES "operator_settlement_configurations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlements" ADD CONSTRAINT "operator_settlements_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlements" ADD CONSTRAINT "operator_settlements_payoutDestinationId_fkey" FOREIGN KEY ("payoutDestinationId") REFERENCES "operator_settlement_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_allocations" ADD CONSTRAINT "operator_settlement_allocations_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "operator_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_allocations" ADD CONSTRAINT "operator_settlement_allocations_operatorRevenueId_fkey" FOREIGN KEY ("operatorRevenueId") REFERENCES "operator_revenues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_allocations" ADD CONSTRAINT "operator_settlement_allocations_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "operator_settlement_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_adjustments" ADD CONSTRAINT "operator_settlement_adjustments_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_adjustments" ADD CONSTRAINT "operator_settlement_adjustments_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "operator_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_adjustments" ADD CONSTRAINT "operator_settlement_adjustments_operatorRevenueId_fkey" FOREIGN KEY ("operatorRevenueId") REFERENCES "operator_revenues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_destinations" ADD CONSTRAINT "operator_settlement_destinations_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_history" ADD CONSTRAINT "operator_settlement_history_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "operator_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_settlement_attempts" ADD CONSTRAINT "operator_settlement_attempts_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "operator_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_financial_holds" ADD CONSTRAINT "operator_financial_holds_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_financial_holds" ADD CONSTRAINT "operator_financial_holds_operatorRevenueId_fkey" FOREIGN KEY ("operatorRevenueId") REFERENCES "operator_revenues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_chargeback_cases" ADD CONSTRAINT "operator_chargeback_cases_operatorRevenueId_fkey" FOREIGN KEY ("operatorRevenueId") REFERENCES "operator_revenues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The clearing account for transfers to Operators. OPERATOR_PAYABLE was seeded by Part 18.
INSERT INTO "ledger_accounts" ("id", "accountCode", "accountName", "accountType", "currency", "status", "description", "updatedAt") VALUES
  (gen_random_uuid()::text, 'OPERATOR_SETTLEMENT_CLEARING', 'Operator Settlement Clearing', 'CLEARING', 'EUR', 'ACTIVE', 'Transfers sent to Operators by the settlement provider, awaiting bank reconciliation', now());

ALTER TABLE "operator_commercial_agreements"
  ADD CONSTRAINT "operator_agreements_dates" CHECK ("effectiveUntil" IS NULL OR "effectiveUntil" >= "effectiveFrom"),
  ADD CONSTRAINT "operator_agreements_amounts" CHECK (
    COALESCE("platformCommissionValue", 0) >= 0 AND COALESCE("operatorShareValue", 0) >= 0 AND "fixedServiceFee" >= 0),
  ADD CONSTRAINT "operator_agreements_rates_explicit" CHECK (
    ("platformCommissionType" = 'NONE') = ("platformCommissionValue" IS NULL)
    AND ("operatorShareType" = 'REMAINDER') = ("operatorShareValue" IS NULL));
ALTER TABLE "operator_revenues"
  ADD CONSTRAINT "operator_revenues_non_negative" CHECK (
    "grossEligibleAmount" >= 0 AND COALESCE("driverEarningAmount", 0) >= 0 AND "platformCommission" >= 0
    AND "deductions" >= 0 AND "operatorRevenue" >= 0),
  ADD CONSTRAINT "operator_revenues_adjusted_non_negative" CHECK ("operatorRevenue" + "adjustments" >= 0);
ALTER TABLE "operator_payable_transactions"
  ADD CONSTRAINT "operator_payable_transactions_positive" CHECK ("amount" > 0);
ALTER TABLE "operator_settlement_configurations"
  ADD CONSTRAINT "operator_settlement_configurations_minimum" CHECK ("minimumSettlementAmount" > 0),
  ADD CONSTRAINT "operator_settlement_configurations_dates" CHECK ("effectiveUntil" IS NULL OR "effectiveUntil" >= "effectiveFrom"),
  ADD CONSTRAINT "operator_settlement_configurations_day" CHECK (
    CASE WHEN "settlementFrequency" IN ('WEEKLY', 'BIWEEKLY') THEN "settlementDay" IS NOT NULL AND "settlementDay" BETWEEN 1 AND 7
         WHEN "settlementFrequency" = 'MONTHLY' THEN "settlementDay" IS NOT NULL AND "settlementDay" BETWEEN 1 AND 28
         ELSE "settlementDay" IS NULL END);
ALTER TABLE "operator_settlements"
  ADD CONSTRAINT "operator_settlements_amount_positive" CHECK ("settlementAmount" > 0),
  ADD CONSTRAINT "operator_settlements_period" CHECK ("settlementPeriodEnd" >= "settlementPeriodStart");
ALTER TABLE "operator_settlement_allocations"
  ADD CONSTRAINT "operator_settlement_allocations_non_zero" CHECK ("amount" <> 0),
  ADD CONSTRAINT "operator_settlement_allocations_one_source" CHECK (("operatorRevenueId" IS NULL) <> ("adjustmentId" IS NULL));
ALTER TABLE "operator_settlement_adjustments"
  ADD CONSTRAINT "operator_settlement_adjustments_non_zero" CHECK ("amount" <> 0),
  ADD CONSTRAINT "operator_settlement_adjustments_two_people" CHECK ("createdBy" IS NULL OR "createdBy" IS DISTINCT FROM "approvedBy");
ALTER TABLE "operator_financial_holds"
  ADD CONSTRAINT "operator_financial_holds_amount_positive" CHECK ("amount" IS NULL OR "amount" > 0);

CREATE UNIQUE INDEX "operator_settlements_one_open" ON "operator_settlements" ("operatorId")
  WHERE "settlementStatus" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING', 'REQUIRES_REVIEW');
CREATE UNIQUE INDEX "operator_settlement_allocations_one_revenue" ON "operator_settlement_allocations" ("operatorRevenueId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "operator_settlement_allocations_one_adjustment" ON "operator_settlement_allocations" ("adjustmentId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "operator_settlement_adjustments_one_reversal" ON "operator_settlement_adjustments" ("settlementId")
  WHERE "adjustmentType" = 'SETTLEMENT_REVERSAL' AND "status" IN ('PENDING_APPROVAL', 'APPLIED');
CREATE UNIQUE INDEX "operator_settlement_destinations_one_default" ON "operator_settlement_destinations" ("operatorId") WHERE "isDefault";
CREATE UNIQUE INDEX "operator_settlement_destinations_one_account" ON "operator_settlement_destinations" ("operatorId", "accountFingerprint")
  WHERE "verificationStatus" IN ('PENDING_VERIFICATION', 'VERIFIED', 'SUSPENDED');
CREATE UNIQUE INDEX "operator_financial_holds_one_source" ON "operator_financial_holds" ("operatorRevenueId", "referenceType", "referenceId")
  WHERE "createdBy" IS NULL;
CREATE UNIQUE INDEX "operator_finance_records_one_open" ON "operator_finance_reconciliation_records" ("check", "subjectType", "subjectId")
  WHERE "status" IN ('OPEN', 'ESCALATED');

-- The original calculation of a revenue record can never change; corrections are separate rows.
CREATE OR REPLACE FUNCTION "operator_revenues_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['adjustments', 'settledAmount', 'reservedAmount', 'revenueStatus', 'heldFromStatus', 'version',
    'confirmedAt', 'availableAt', 'ledgerPostedAt', 'ledgerTransactionId', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'operator_revenues is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The original revenue calculation is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "operator_revenues_immutable" BEFORE UPDATE OR DELETE ON "operator_revenues"
  FOR EACH ROW EXECUTE FUNCTION "operator_revenues_guard"();

-- The amounts, the period and both snapshots are fixed when the settlement is prepared.
CREATE OR REPLACE FUNCTION "operator_settlements_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['settlementStatus', 'version', 'providerReference', 'failureCode', 'failureReason', 'reviewReason',
    'approvedBy', 'notifiedStatus', 'approvedAt', 'processedAt', 'completedAt', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'operator_settlements is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'The settlement calculation is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "operator_settlements_immutable" BEFORE UPDATE OR DELETE ON "operator_settlements"
  FOR EACH ROW EXECUTE FUNCTION "operator_settlements_guard"();

-- An agreement version may be edited only while it is a draft; afterwards only its life cycle moves.
CREATE OR REPLACE FUNCTION "operator_agreements_guard"() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['agreementStatus', 'effectiveFrom', 'effectiveUntil', 'approvedBy', 'updatedBy', 'suspendedBy',
    'terminatedBy', 'approvedAt', 'suspendedAt', 'terminatedAt', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'operator_commercial_agreements is append-only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."agreementStatus" <> 'DRAFT' AND (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'A submitted agreement version is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."agreementStatus" NOT IN ('DRAFT', 'PENDING_APPROVAL') AND NEW."effectiveFrom" <> OLD."effectiveFrom" THEN
    RAISE EXCEPTION 'The start of an agreement in force is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "operator_agreements_immutable" BEFORE UPDATE OR DELETE ON "operator_commercial_agreements"
  FOR EACH ROW EXECUTE FUNCTION "operator_agreements_guard"();

-- `driver_finance_history_guard` (Part 19) is generic: it refuses every update and delete.
CREATE TRIGGER "operator_settlement_history_no_change" BEFORE UPDATE OR DELETE ON "operator_settlement_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
CREATE TRIGGER "operator_finance_history_no_change" BEFORE UPDATE OR DELETE ON "operator_finance_history"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
CREATE TRIGGER "operator_payable_transactions_no_change" BEFORE UPDATE OR DELETE ON "operator_payable_transactions"
  FOR EACH ROW EXECUTE FUNCTION "driver_finance_history_guard"();
