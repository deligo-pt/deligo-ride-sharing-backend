-- Part 18 Wallet & Transaction Management System
-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('RIDE', 'WALLET_TOP_UP');

-- CreateEnum
CREATE TYPE "WalletOwnerType" AS ENUM ('CUSTOMER', 'USER');

-- CreateEnum
CREATE TYPE "WalletType" AS ENUM ('CUSTOMER_WALLET', 'LEGACY_USER_WALLET');

-- CreateEnum
CREATE TYPE "WalletStatus" AS ENUM ('ACTIVE', 'FROZEN', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "WalletTransactionStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED', 'REVERSED');

-- CreateEnum
CREATE TYPE "WalletTransactionDirection" AS ENUM ('CREDIT', 'DEBIT', 'NONE');

-- CreateEnum
CREATE TYPE "WalletSourceType" AS ENUM ('WALLET_TOP_UP', 'WALLET_PAYMENT', 'PAYMENT_CONFIRMATION', 'APPROVED_REFUND', 'FINANCIAL_ADJUSTMENT', 'WALLET_RESERVATION', 'WALLET_RELEASE', 'APPROVED_EXTERNAL_FINANCIAL_EVENT', 'REFERRAL_REWARD', 'WALLET_REVERSAL');

-- CreateEnum
CREATE TYPE "LedgerAccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE', 'CLEARING');

-- CreateEnum
CREATE TYPE "LedgerAccountStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "LedgerTransactionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'REVERSED');

-- CreateEnum
CREATE TYPE "WalletReservationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "WalletAdjustmentType" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "WalletAdjustmentStatus" AS ENUM ('PENDING_APPROVAL', 'APPLIED', 'REJECTED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "WalletReconciliationRunStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "WalletReconciliationCheck" AS ENUM ('BALANCE_MISMATCH', 'RESERVED_MISMATCH', 'PENDING_MISMATCH', 'UNBALANCED_JOURNAL', 'MISSING_LEDGER_ENTRIES', 'DUPLICATE_TRANSACTION', 'STUCK_TRANSACTION', 'EXPIRED_RESERVATION', 'REFUND_INCONSISTENT', 'TOP_UP_PAYMENT_MISMATCH', 'NEGATIVE_BALANCE');

-- CreateEnum
CREATE TYPE "WalletReconciliationRecordStatus" AS ENUM ('OPEN', 'RESOLVED', 'ESCALATED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'CREDIT';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'DEBIT';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'TOP_UP';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'RIDE_PAYMENT';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'REFUND';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'REVERSAL';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'RESERVATION';
ALTER TYPE "WalletTransactionType" ADD VALUE IF NOT EXISTS 'RELEASE';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "purpose" "PaymentPurpose" NOT NULL DEFAULT 'RIDE',
ADD COLUMN     "walletTransactionReference" TEXT,
ALTER COLUMN "rideId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "wallet_transactions" ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "direction" "WalletTransactionDirection" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "grossAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "initiatedByUserId" TEXT,
ADD COLUMN     "ledgerTransactionId" TEXT,
ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "originalTransactionId" TEXT,
ADD COLUMN     "paymentReference" TEXT,
ADD COLUMN     "refundReference" TEXT,
ADD COLUMN     "reservationId" TEXT,
ADD COLUMN     "reservedDelta" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "rideId" TEXT,
ADD COLUMN     "sourceId" TEXT,
ADD COLUMN     "sourceType" "WalletSourceType",
ADD COLUMN     "status" "WalletTransactionStatus" NOT NULL DEFAULT 'COMPLETED',
ADD COLUMN     "transactionReference" TEXT DEFAULT ('WTX-' || upper(substr(replace((gen_random_uuid())::text, '-', ''), 1, 14)));

-- AlterTable
ALTER TABLE "wallets" ADD COLUMN     "ownerId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "ownerType" "WalletOwnerType" NOT NULL DEFAULT 'USER',
ADD COLUMN     "pendingBalance" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "reservedBalance" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "status" "WalletStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedBy" TEXT,
ADD COLUMN     "statusReason" TEXT,
ADD COLUMN     "walletReference" TEXT NOT NULL DEFAULT ('WLT-' || upper(substr(replace((gen_random_uuid())::text, '-', ''), 1, 12))),
ADD COLUMN     "walletType" "WalletType" NOT NULL DEFAULT 'LEGACY_USER_WALLET';

-- Wallet ownership (ADR-001): CUSTOMER wallets are owned by CustomerProfile.id, every other
-- existing wallet stays a legacy per-User wallet that holds referral rewards.
UPDATE "wallets" w
SET "ownerType" = 'CUSTOMER', "ownerId" = cp."id", "walletType" = 'CUSTOMER_WALLET'
FROM "customer_profiles" cp
WHERE cp."userId" = w."userId";

UPDATE "wallets" SET "ownerId" = "userId" WHERE "ownerId" = '';

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "accountType" "LedgerAccountType" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "status" "LedgerAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_transactions" (
    "id" TEXT NOT NULL,
    "transactionReference" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT,
    "description" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "status" "LedgerTransactionStatus" NOT NULL DEFAULT 'COMPLETED',
    "idempotencyKey" TEXT,
    "reversalOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ledger_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" TEXT NOT NULL,
    "ledgerTransactionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "walletId" TEXT,
    "debitAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "creditAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_reservations" (
    "id" TEXT NOT NULL,
    "reservationReference" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "sourceType" "WalletSourceType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "status" "WalletReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "idempotencyKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "releaseReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_adjustments" (
    "id" TEXT NOT NULL,
    "adjustmentReference" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "originalTransactionId" TEXT,
    "adjustmentType" "WalletAdjustmentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "reason" TEXT NOT NULL,
    "evidenceReference" TEXT,
    "status" "WalletAdjustmentStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "requestedById" TEXT NOT NULL,
    "approvedById" TEXT,
    "rejectedById" TEXT,
    "makerCheckerRequestId" TEXT,
    "walletTransactionId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_reconciliation_runs" (
    "id" TEXT NOT NULL,
    "runReference" TEXT NOT NULL,
    "status" "WalletReconciliationRunStatus" NOT NULL DEFAULT 'RUNNING',
    "trigger" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "walletsChecked" INTEGER NOT NULL DEFAULT 0,
    "discrepancies" INTEGER NOT NULL DEFAULT 0,
    "escalated" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,

    CONSTRAINT "wallet_reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_reconciliation_records" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "walletId" TEXT,
    "check" "WalletReconciliationCheck" NOT NULL,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "expectedValue" TEXT,
    "actualValue" TEXT,
    "details" JSONB,
    "status" "WalletReconciliationRecordStatus" NOT NULL DEFAULT 'OPEN',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_reconciliation_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_accountCode_key" ON "ledger_accounts"("accountCode");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_transactionReference_key" ON "ledger_transactions"("transactionReference");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_idempotencyKey_key" ON "ledger_transactions"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_reversalOfId_key" ON "ledger_transactions"("reversalOfId");

-- CreateIndex
CREATE INDEX "ledger_transactions_sourceType_sourceId_idx" ON "ledger_transactions"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "ledger_transactions_status_createdAt_idx" ON "ledger_transactions"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ledger_entries_ledgerTransactionId_idx" ON "ledger_entries"("ledgerTransactionId");

-- CreateIndex
CREATE INDEX "ledger_entries_accountId_createdAt_idx" ON "ledger_entries"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "ledger_entries_walletId_idx" ON "ledger_entries"("walletId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_reservations_reservationReference_key" ON "wallet_reservations"("reservationReference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_reservations_idempotencyKey_key" ON "wallet_reservations"("idempotencyKey");

-- CreateIndex
CREATE INDEX "wallet_reservations_walletId_status_idx" ON "wallet_reservations"("walletId", "status");

-- CreateIndex
CREATE INDEX "wallet_reservations_status_expiresAt_idx" ON "wallet_reservations"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "wallet_reservations_sourceType_sourceId_idx" ON "wallet_reservations"("sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_adjustments_adjustmentReference_key" ON "wallet_adjustments"("adjustmentReference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_adjustments_makerCheckerRequestId_key" ON "wallet_adjustments"("makerCheckerRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_adjustments_walletTransactionId_key" ON "wallet_adjustments"("walletTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_adjustments_idempotencyKey_key" ON "wallet_adjustments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "wallet_adjustments_walletId_createdAt_idx" ON "wallet_adjustments"("walletId", "createdAt");

-- CreateIndex
CREATE INDEX "wallet_adjustments_status_createdAt_idx" ON "wallet_adjustments"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_reconciliation_runs_runReference_key" ON "wallet_reconciliation_runs"("runReference");

-- CreateIndex
CREATE INDEX "wallet_reconciliation_runs_startedAt_idx" ON "wallet_reconciliation_runs"("startedAt");

-- CreateIndex
CREATE INDEX "wallet_reconciliation_records_status_check_idx" ON "wallet_reconciliation_records"("status", "check");

-- CreateIndex
CREATE INDEX "wallet_reconciliation_records_walletId_status_idx" ON "wallet_reconciliation_records"("walletId", "status");

-- CreateIndex
CREATE INDEX "wallet_reconciliation_records_runId_idx" ON "wallet_reconciliation_records"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_walletTransactionReference_key" ON "payments"("walletTransactionReference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_transactionReference_key" ON "wallet_transactions"("transactionReference");

-- CreateIndex
CREATE INDEX "wallet_transactions_walletId_createdAt_idx" ON "wallet_transactions"("walletId", "createdAt");

-- CreateIndex
CREATE INDEX "wallet_transactions_status_type_createdAt_idx" ON "wallet_transactions"("status", "type", "createdAt");

-- CreateIndex
CREATE INDEX "wallet_transactions_rideId_idx" ON "wallet_transactions"("rideId");

-- CreateIndex
CREATE INDEX "wallet_transactions_paymentReference_idx" ON "wallet_transactions"("paymentReference");

-- CreateIndex
CREATE INDEX "wallet_transactions_originalTransactionId_idx" ON "wallet_transactions"("originalTransactionId");

-- CreateIndex
CREATE INDEX "wallet_transactions_reservationId_idx" ON "wallet_transactions"("reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_walletReference_key" ON "wallets"("walletReference");

-- CreateIndex
CREATE INDEX "wallets_status_idx" ON "wallets"("status");

-- CreateIndex
CREATE INDEX "wallets_ownerType_ownerId_idx" ON "wallets"("ownerType", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_ownerType_ownerId_walletType_currency_key" ON "wallets"("ownerType", "ownerId", "walletType", "currency");

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_originalTransactionId_fkey" FOREIGN KEY ("originalTransactionId") REFERENCES "wallet_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "wallet_reservations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_ledgerTransactionId_fkey" FOREIGN KEY ("ledgerTransactionId") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_ledgerTransactionId_fkey" FOREIGN KEY ("ledgerTransactionId") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_reservations" ADD CONSTRAINT "wallet_reservations_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_adjustments" ADD CONSTRAINT "wallet_adjustments_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_adjustments" ADD CONSTRAINT "wallet_adjustments_walletTransactionId_fkey" FOREIGN KEY ("walletTransactionId") REFERENCES "wallet_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_reconciliation_records" ADD CONSTRAINT "wallet_reconciliation_records_runId_fkey" FOREIGN KEY ("runId") REFERENCES "wallet_reconciliation_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_reconciliation_records" ADD CONSTRAINT "wallet_reconciliation_records_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- Part 18 custom SQL: ownership backfill, chart of accounts, ledger backfill, invariants.
-- ---------------------------------------------------------------------------------------------

-- Historical wallet transactions become completed, directional, sourced rows.
UPDATE "wallet_transactions"
SET "grossAmount" = abs("amount"),
    "direction" = CASE WHEN "amount" > 0 THEN 'CREDIT'::"WalletTransactionDirection" ELSE 'DEBIT'::"WalletTransactionDirection" END,
    "sourceType" = CASE WHEN "type"::text = 'REFERRAL_REWARD' THEN 'REFERRAL_REWARD'::"WalletSourceType" ELSE 'FINANCIAL_ADJUSTMENT'::"WalletSourceType" END,
    "sourceId" = "referralId",
    "completedAt" = "createdAt";

-- Provisional chart of accounts (Part 18 §9.2). Not approved by the accountant yet (§26 Q22).
INSERT INTO "ledger_accounts" ("id", "accountCode", "accountName", "accountType", "currency", "status", "description", "updatedAt") VALUES
  (gen_random_uuid()::text, 'CUSTOMER_WALLET_LIABILITY', 'Customer Wallet Liability', 'LIABILITY', 'EUR', 'ACTIVE', 'Prepaid Customer wallet balances owed to Customers', now()),
  (gen_random_uuid()::text, 'PAYMENT_GATEWAY_CLEARING', 'Payment Gateway Clearing', 'CLEARING', 'EUR', 'ACTIVE', 'Funds in transit from the external payment gateway', now()),
  (gen_random_uuid()::text, 'RIDE_PAYMENT_CLEARING', 'Ride Payment Clearing', 'CLEARING', 'EUR', 'ACTIVE', 'Wallet funds spent on Rides, awaiting allocation by the owning modules', now()),
  (gen_random_uuid()::text, 'REFUND_CLEARING', 'Refund Clearing', 'CLEARING', 'EUR', 'ACTIVE', 'Approved refunds credited to Customer wallets', now()),
  (gen_random_uuid()::text, 'PROMOTIONAL_CREDIT', 'Promotional Credit', 'EXPENSE', 'EUR', 'ACTIVE', 'Referral rewards and other promotional credit', now()),
  (gen_random_uuid()::text, 'FINANCIAL_ADJUSTMENT', 'Financial Adjustment Account', 'CLEARING', 'EUR', 'ACTIVE', 'Authorised manual wallet corrections', now()),
  (gen_random_uuid()::text, 'DRIVER_PAYABLE', 'Driver Payable', 'LIABILITY', 'EUR', 'ACTIVE', 'Owned by Part 19; posted through the Part 18 ledger service', now()),
  (gen_random_uuid()::text, 'OPERATOR_PAYABLE', 'Operator Payable', 'LIABILITY', 'EUR', 'ACTIVE', 'Owned by Part 20; posted through the Part 18 ledger service', now()),
  (gen_random_uuid()::text, 'PLATFORM_REVENUE', 'Platform Revenue', 'REVENUE', 'EUR', 'ACTIVE', 'Owned by Part 20; posted through the Part 18 ledger service', now());

-- Every historical wallet entry gets a balanced journal, so the ledger can rebuild every balance.
CREATE TEMP TABLE "_p18_backfill" AS
SELECT wt."id" AS "wtid", gen_random_uuid()::text AS "ltid", wt."walletId", wt."amount", wt."currency",
       wt."type"::text AS "ttype", wt."createdAt"
FROM "wallet_transactions" wt;

INSERT INTO "ledger_transactions"
  ("id", "transactionReference", "sourceType", "sourceId", "description", "currency", "status", "idempotencyKey", "createdAt", "completedAt")
SELECT b."ltid", 'LTX-' || upper(substr(replace(b."ltid", '-', ''), 1, 14)),
       CASE WHEN b."ttype" = 'REFERRAL_REWARD' THEN 'REFERRAL_REWARD' ELSE 'FINANCIAL_ADJUSTMENT' END,
       b."wtid", 'Backfilled wallet entry', b."currency", 'COMPLETED', 'backfill:' || b."wtid", b."createdAt", b."createdAt"
FROM "_p18_backfill" b;

UPDATE "wallet_transactions" wt SET "ledgerTransactionId" = b."ltid" FROM "_p18_backfill" b WHERE b."wtid" = wt."id";

INSERT INTO "ledger_entries" ("id", "ledgerTransactionId", "accountId", "walletId", "debitAmount", "creditAmount", "currency", "createdAt")
SELECT gen_random_uuid()::text, b."ltid", (SELECT "id" FROM "ledger_accounts" WHERE "accountCode" = 'CUSTOMER_WALLET_LIABILITY'),
       b."walletId", GREATEST(-b."amount", 0), GREATEST(b."amount", 0), b."currency", b."createdAt"
FROM "_p18_backfill" b WHERE b."amount" <> 0;

INSERT INTO "ledger_entries" ("id", "ledgerTransactionId", "accountId", "walletId", "debitAmount", "creditAmount", "currency", "createdAt")
SELECT gen_random_uuid()::text, b."ltid",
       (SELECT "id" FROM "ledger_accounts" WHERE "accountCode" = CASE WHEN b."ttype" = 'REFERRAL_REWARD' THEN 'PROMOTIONAL_CREDIT' ELSE 'FINANCIAL_ADJUSTMENT' END),
       NULL, GREATEST(b."amount", 0), GREATEST(-b."amount", 0), b."currency", b."createdAt"
FROM "_p18_backfill" b WHERE b."amount" <> 0;

DROP TABLE "_p18_backfill";

-- Money invariants.
ALTER TABLE "wallets"
  ADD CONSTRAINT "wallets_reserved_non_negative" CHECK ("reservedBalance" >= 0),
  ADD CONSTRAINT "wallets_pending_non_negative" CHECK ("pendingBalance" >= 0),
  ADD CONSTRAINT "wallets_reserved_within_balance" CHECK ("reservedBalance" <= "balance");

ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_gross_non_negative" CHECK ("grossAmount" >= 0);
ALTER TABLE "wallet_reservations" ADD CONSTRAINT "wallet_reservations_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "wallet_adjustments" ADD CONSTRAINT "wallet_adjustments_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_one_side" CHECK (
  ("debitAmount" > 0 AND "creditAmount" = 0) OR ("creditAmount" > 0 AND "debitAmount" = 0)
);

-- Wallet ownership is derived, never trusted from the caller: a User with a CustomerProfile owns a
-- CUSTOMER_WALLET keyed by that profile, any other User keeps a legacy wallet keyed by User.id.
CREATE OR REPLACE FUNCTION "wallet_owner_defaults"() RETURNS trigger AS $$
DECLARE profile_id text;
BEGIN
  IF NEW."ownerId" IS NULL OR NEW."ownerId" = '' THEN
    SELECT "id" INTO profile_id FROM "customer_profiles" WHERE "userId" = NEW."userId";
    IF profile_id IS NOT NULL THEN
      NEW."ownerType" := 'CUSTOMER';
      NEW."ownerId" := profile_id;
      NEW."walletType" := 'CUSTOMER_WALLET';
    ELSE
      NEW."ownerType" := 'USER';
      NEW."ownerId" := NEW."userId";
      NEW."walletType" := 'LEGACY_USER_WALLET';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "wallets_owner_defaults" BEFORE INSERT ON "wallets"
  FOR EACH ROW EXECUTE FUNCTION "wallet_owner_defaults"();

CREATE OR REPLACE FUNCTION "wallet_adopt_customer_profile"() RETURNS trigger AS $$
BEGIN
  UPDATE "wallets" SET "ownerType" = 'CUSTOMER', "ownerId" = NEW."id", "walletType" = 'CUSTOMER_WALLET'
  WHERE "userId" = NEW."userId" AND "ownerType" = 'USER';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "customer_profiles_wallet_owner" AFTER INSERT ON "customer_profiles"
  FOR EACH ROW EXECUTE FUNCTION "wallet_adopt_customer_profile"();

-- Ownership never changes after creation (§6.4) except through the profile adoption above.
CREATE OR REPLACE FUNCTION "wallet_owner_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."userId" <> OLD."userId" THEN
    RAISE EXCEPTION 'Wallet user cannot change' USING ERRCODE = '23514';
  END IF;
  IF OLD."ownerType" = 'CUSTOMER' AND (NEW."ownerType" <> OLD."ownerType" OR NEW."ownerId" <> OLD."ownerId") THEN
    RAISE EXCEPTION 'Wallet ownership is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."currency" <> OLD."currency" THEN
    RAISE EXCEPTION 'Wallet currency is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "wallets_owner_immutable" BEFORE UPDATE ON "wallets"
  FOR EACH ROW EXECUTE FUNCTION "wallet_owner_immutable"();

-- The ledger is append-only. Only the test purge helper sets app.ledger_purge.
CREATE OR REPLACE FUNCTION "ledger_entries_immutable"() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.ledger_purge', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Ledger entries are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ledger_entries_no_change" BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION "ledger_entries_immutable"();

CREATE OR REPLACE FUNCTION "ledger_transactions_guard"() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.ledger_purge', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Ledger transactions cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW."transactionReference" <> OLD."transactionReference"
     OR NEW."sourceType" <> OLD."sourceType"
     OR NEW."sourceId" IS DISTINCT FROM OLD."sourceId"
     OR NEW."currency" <> OLD."currency"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
     OR NEW."reversalOfId" IS DISTINCT FROM OLD."reversalOfId" THEN
    RAISE EXCEPTION 'Ledger transactions are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('COMPLETED', 'REVERSED', 'FAILED') AND NEW."status" <> OLD."status"
     AND NOT (OLD."status" = 'COMPLETED' AND NEW."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'A completed ledger transaction can only be marked reversed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ledger_transactions_no_change" BEFORE UPDATE OR DELETE ON "ledger_transactions"
  FOR EACH ROW EXECUTE FUNCTION "ledger_transactions_guard"();

-- Every journal balances (Total Debits = Total Credits), checked when the transaction commits.
CREATE OR REPLACE FUNCTION "ledger_journal_balanced"() RETURNS trigger AS $$
DECLARE debits numeric; credits numeric; entries integer;
BEGIN
  SELECT COALESCE(SUM("debitAmount"), 0), COALESCE(SUM("creditAmount"), 0), COUNT(*)
  INTO debits, credits, entries FROM "ledger_entries" WHERE "ledgerTransactionId" = NEW."ledgerTransactionId";
  IF entries < 2 OR debits <> credits THEN
    RAISE EXCEPTION 'Ledger journal % is not balanced (debits %, credits %)', NEW."ledgerTransactionId", debits, credits
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "ledger_entries_balanced" AFTER INSERT ON "ledger_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ledger_journal_balanced"();
