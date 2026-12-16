-- M9: maker-checker (Admin & Super Admin spec 5 and 8.6; ADR-006, ADR-015). The only approval record.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "MakerCheckerStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MakerCheckerCloseReason" AS ENUM ('NONE', 'CHECKER_REJECTED', 'EXECUTION_STALE', 'TIMEOUT', 'MAKER_WITHDREW', 'MAKER_DEACTIVATED', 'SUBJECT_CHANGED', 'POLICY_CHANGED', 'ADMIN_CANCELLED');

-- CreateEnum
CREATE TYPE "MakerCheckerRequestSource" AS ENUM ('ADMIN', 'END_USER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "MakerCheckerActionType" AS ENUM ('ADMIN_SUPER_ADMIN_CREATE', 'ADMIN_TIER_CHANGE', 'ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE', 'ADMIN_SUPER_ADMIN_DEACTIVATE', 'ADMIN_SUPER_ADMIN_REACTIVATE', 'ADMIN_MFA_RESET', 'ADMIN_ROLE_TEMPLATE_CHANGE', 'ADMIN_IP_ALLOWLIST_CHANGE', 'WALLET_MANUAL_ADJUSTMENT', 'EARNING_MANUAL_ADJUSTMENT', 'OPERATOR_FINANCIAL_ADJUSTMENT', 'REFUND_APPROVAL', 'PAYOUT_APPROVAL', 'PAYOUT_OVERRIDE', 'FINANCIAL_HOLD_RELEASE', 'SETTLEMENT_APPROVAL', 'SETTING_CHANGE', 'FEATURE_FLAG_RELEASE', 'PRICING_CONFIG_ACTIVATION', 'PRIVACY_ERASURE_APPROVAL', 'SENSITIVE_DATA_EXPORT', 'RIDE_EXCEPTIONAL_TERMINATION');

-- CreateTable
CREATE TABLE "maker_checker_requests" (
    "id" TEXT NOT NULL,
    "actionType" "MakerCheckerActionType" NOT NULL,
    "status" "MakerCheckerStatus" NOT NULL DEFAULT 'PENDING',
    "closeReason" "MakerCheckerCloseReason" NOT NULL DEFAULT 'NONE',
    "requestSource" "MakerCheckerRequestSource" NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "subjectUserId" TEXT,
    "subjectVersion" TEXT,
    "requestedByUserId" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestReason" TEXT NOT NULL,
    "gateMode" TEXT NOT NULL,
    "policySnapshot" JSONB NOT NULL,
    "amount" DECIMAL(14,2),
    "currency" TEXT,
    "checkerRule" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "payloadSecure" BYTEA,
    "payloadHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "requesterStepUpScope" TEXT,
    "requesterStepUpVerifiedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "deciderStepUpScope" TEXT,
    "deciderStepUpVerifiedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "executionRef" JSONB,
    "idempotencyKey" TEXT,
    "requestId" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "maker_checker_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maker_checker_requests_status_actionType_requestedAt_idx" ON "maker_checker_requests"("status", "actionType", "requestedAt" DESC);

-- CreateIndex
CREATE INDEX "maker_checker_requests_requestedByUserId_status_idx" ON "maker_checker_requests"("requestedByUserId", "status");

-- CreateIndex
CREATE INDEX "maker_checker_requests_subjectType_subjectId_idx" ON "maker_checker_requests"("subjectType", "subjectId");

-- CreateIndex
CREATE INDEX "maker_checker_requests_decidedByUserId_idx" ON "maker_checker_requests"("decidedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "maker_checker_requests_requestedByUserId_idempotencyKey_key" ON "maker_checker_requests"("requestedByUserId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_makerCheckerRequestId_fkey" FOREIGN KEY ("makerCheckerRequestId") REFERENCES "maker_checker_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maker_checker_requests" ADD CONSTRAINT "maker_checker_requests_subjectUserId_fkey" FOREIGN KEY ("subjectUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maker_checker_requests" ADD CONSTRAINT "maker_checker_requests_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maker_checker_requests" ADD CONSTRAINT "maker_checker_requests_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_change_history" ADD CONSTRAINT "setting_change_history_makerCheckerRequestId_fkey" FOREIGN KEY ("makerCheckerRequestId") REFERENCES "maker_checker_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One pending request per subject and type.
CREATE UNIQUE INDEX "maker_checker_requests_one_pending_per_subject"
  ON "maker_checker_requests" ("actionType", "subjectType", "subjectId") WHERE "status" = 'PENDING';
CREATE INDEX "maker_checker_requests_pending_expiry_idx"
  ON "maker_checker_requests" ("expiresAt") WHERE "status" = 'PENDING';

ALTER TABLE "maker_checker_requests"
  ADD CONSTRAINT "maker_checker_requests_self_approval_chk"
    CHECK ("decidedByUserId" IS NULL OR "requestedByUserId" IS NULL OR "decidedByUserId" <> "requestedByUserId"),
  ADD CONSTRAINT "maker_checker_requests_subject_approval_chk"
    CHECK ("decidedByUserId" IS NULL OR "subjectUserId" IS NULL OR "decidedByUserId" <> "subjectUserId"),
  ADD CONSTRAINT "maker_checker_requests_pending_undecided_chk"
    CHECK ("status" <> 'PENDING' OR ("decidedByUserId" IS NULL AND "decidedAt" IS NULL AND "executedAt" IS NULL)),
  ADD CONSTRAINT "maker_checker_requests_decision_recorded_chk"
    CHECK ("status" NOT IN ('APPROVED', 'REJECTED') OR ("decidedByUserId" IS NOT NULL AND "decidedAt" IS NOT NULL)),
  ADD CONSTRAINT "maker_checker_requests_executed_chk"
    CHECK ("status" <> 'APPROVED' OR "executedAt" IS NOT NULL),
  ADD CONSTRAINT "maker_checker_requests_reason_chk"
    CHECK (char_length("requestReason") BETWEEN 3 AND 500);

-- A request starts PENDING; what the maker asked for never changes; a closed request is immutable
-- (only the encrypted payload may be erased).
CREATE OR REPLACE FUNCTION maker_checker_requests_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' THEN
      RAISE EXCEPTION 'an approval request starts PENDING' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" <> 'PENDING' THEN
    IF NEW."payloadSecure" IS NULL
       AND (to_jsonb(NEW) - 'payloadSecure') = (to_jsonb(OLD) - 'payloadSecure') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a closed approval request cannot change' USING ERRCODE = 'check_violation';
  END IF;

  IF ROW(NEW."id", NEW."actionType", NEW."requestSource", NEW."subjectType", NEW."subjectId",
         NEW."subjectUserId", NEW."subjectVersion", NEW."requestedByUserId", NEW."requestedAt",
         NEW."checkerRule", NEW."payload", NEW."payloadHash")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."actionType", OLD."requestSource", OLD."subjectType", OLD."subjectId",
         OLD."subjectUserId", OLD."subjectVersion", OLD."requestedByUserId", OLD."requestedAt",
         OLD."checkerRule", OLD."payload", OLD."payloadHash") THEN
    RAISE EXCEPTION 'what an approval request asks for cannot change' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" IN ('APPROVED', 'REJECTED') THEN
    IF NEW."decidedByUserId" = NEW."requestedByUserId" OR NEW."decidedByUserId" = NEW."subjectUserId" THEN
      RAISE EXCEPTION 'neither the maker nor the subject may decide a request'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'APPROVED' AND OLD."expiresAt" <= (now() AT TIME ZONE 'UTC') THEN
      RAISE EXCEPTION 'an expired request cannot be approved' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "maker_checker_requests_guard_trg"
  BEFORE INSERT OR UPDATE ON "maker_checker_requests"
  FOR EACH ROW EXECUTE FUNCTION maker_checker_requests_guard();
