-- M3: read-only ConfigProvider storage (Global Settings spec 6.1, 6.2; ADR-006, ADR-012).
--
-- system_settings holds the current value of each setting; setting_change_history is the append-only
-- ledger. Rows are seeded by the application from the code definitions, not here: the initial values
-- come from each deployment's environment variables.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "SettingValueType" AS ENUM ('STRING', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'ENUM', 'STRING_LIST', 'INTEGER_LIST', 'JSON');

-- CreateEnum
CREATE TYPE "ConfigChangeKind" AS ENUM ('SETTING_VALUE_SET', 'SETTING_VALUE_UPDATED', 'SETTING_RESET_TO_DEFAULT', 'SEED');

-- CreateEnum
CREATE TYPE "ConfigChangeStatus" AS ENUM ('PENDING_APPROVAL', 'APPLIED', 'REJECTED', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "system_settings" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "valueType" "SettingValueType" NOT NULL,
    "value" JSONB,
    "isConfigured" BOOLEAN NOT NULL DEFAULT false,
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "isCritical" BOOLEAN NOT NULL DEFAULT false,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "ownerModule" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "setting_change_history" (
    "id" TEXT NOT NULL,
    "settingKey" TEXT NOT NULL,
    "changeKind" "ConfigChangeKind" NOT NULL,
    "status" "ConfigChangeStatus" NOT NULL,
    "previousValue" JSONB,
    "newValue" JSONB,
    "previousVersion" INTEGER NOT NULL,
    "newVersion" INTEGER,
    "reason" TEXT NOT NULL,
    "requestedByUserId" TEXT,
    "approvedByUserId" TEXT,
    "makerCheckerRequestId" TEXT,
    "sourceModule" TEXT,
    "requestId" TEXT,
    "correlationId" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "setting_change_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "system_settings_key_key" ON "system_settings"("key");

-- CreateIndex
CREATE INDEX "system_settings_namespace_idx" ON "system_settings"("namespace");

-- CreateIndex
CREATE INDEX "system_settings_isPublic_isActive_idx" ON "system_settings"("isPublic", "isActive");

-- CreateIndex
CREATE INDEX "setting_change_history_settingKey_createdAt_idx" ON "setting_change_history"("settingKey", "createdAt");

-- CreateIndex
CREATE INDEX "setting_change_history_status_requestedAt_idx" ON "setting_change_history"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "setting_change_history_makerCheckerRequestId_idx" ON "setting_change_history"("makerCheckerRequestId");


-- Constraints Prisma cannot express.
ALTER TABLE "system_settings"
  ADD CONSTRAINT "system_settings_key_format_chk"
    CHECK ("key" ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*){1,4}$'),
  ADD CONSTRAINT "system_settings_configured_value_chk"
    CHECK (NOT "isConfigured" OR "value" IS NOT NULL);

ALTER TABLE "setting_change_history"
  ADD CONSTRAINT "setting_change_history_reason_chk"
    CHECK (char_length("reason") BETWEEN 3 AND 500),
  ADD CONSTRAINT "setting_change_history_actor_chk"
    CHECK ("requestedByUserId" IS NOT NULL OR "sourceModule" IS NOT NULL),
  ADD CONSTRAINT "setting_change_history_self_approval_chk"
    CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "requestedByUserId");

-- One change awaiting approval per key.
CREATE UNIQUE INDEX "setting_change_history_one_pending_per_key"
  ON "setting_change_history" ("settingKey") WHERE "status" = 'PENDING_APPROVAL';

-- Append-only: only the decision of a PENDING_APPROVAL row can be recorded.
CREATE OR REPLACE FUNCTION setting_change_history_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" = 'PENDING_APPROVAL'
     AND ROW(NEW."id", NEW."settingKey", NEW."changeKind", NEW."previousValue", NEW."newValue",
             NEW."previousVersion", NEW."reason", NEW."requestedByUserId", NEW."makerCheckerRequestId",
             NEW."sourceModule", NEW."requestedAt", NEW."createdAt")
         IS NOT DISTINCT FROM
         ROW(OLD."id", OLD."settingKey", OLD."changeKind", OLD."previousValue", OLD."newValue",
             OLD."previousVersion", OLD."reason", OLD."requestedByUserId", OLD."makerCheckerRequestId",
             OLD."sourceModule", OLD."requestedAt", OLD."createdAt") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'setting_change_history is append-only (% rejected)', TG_OP
    -- check_violation: Prisma reports restrict_violation as a foreign-key error and drops the message.
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "setting_change_history_append_only"
  BEFORE UPDATE OR DELETE ON "setting_change_history"
  FOR EACH ROW EXECUTE FUNCTION setting_change_history_guard();

CREATE TRIGGER "setting_change_history_no_truncate"
  BEFORE TRUNCATE ON "setting_change_history"
  FOR EACH STATEMENT EXECUTE FUNCTION setting_change_history_guard();
