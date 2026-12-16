-- CreateEnum
CREATE TYPE "DriverAccountStatus" AS ENUM ('PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED');

-- CreateEnum
CREATE TYPE "DriverStatusSource" AS ENUM ('SELF', 'ADMIN', 'USER_CASCADE', 'SYSTEM', 'ROLE_REVOKED', 'ERASURE');

-- CreateEnum
CREATE TYPE "DriverStatusReasonCode" AS ENUM ('SAFETY_INCIDENT', 'FRAUD_SUSPECTED', 'DOCUMENT_FRAUD', 'COMPLIANCE_BREACH', 'REPEATED_VIOLATIONS', 'REGULATORY_REQUEST', 'OPERATOR_ESCALATION', 'ADMIN_OTHER', 'DRIVER_REQUEST', 'REGISTRATION_COMPLETED', 'USER_SUSPENDED', 'USER_DEACTIVATED', 'USER_REACTIVATED', 'ROLE_REVOKED', 'ROLE_RESTORED', 'ERASURE_PENDING', 'ERASED');

-- CreateEnum
CREATE TYPE "OutboxEventStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- AlterTable
ALTER TABLE "driver_profiles" ADD COLUMN     "accountStatus" "DriverAccountStatus" NOT NULL DEFAULT 'PENDING_ACTIVATION',
ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "anonymizedAt" TIMESTAMP(3),
ADD COLUMN     "deactivatedAt" TIMESTAMP(3),
ADD COLUMN     "profileLockedAt" TIMESTAMP(3),
ADD COLUMN     "reverificationRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "statusChangedByUserId" TEXT,
ADD COLUMN     "statusNote" TEXT,
ADD COLUMN     "statusReasonCode" "DriverStatusReasonCode",
ADD COLUMN     "statusSource" "DriverStatusSource" NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "userId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "driver_account_status_history" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "driverId" TEXT NOT NULL,
    "fromStatus" "DriverAccountStatus",
    "toStatus" "DriverAccountStatus" NOT NULL,
    "statusSource" "DriverStatusSource" NOT NULL,
    "statusReasonCode" "DriverStatusReasonCode",
    "actorUserId" TEXT,
    "transitionCode" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_account_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "eventName" TEXT NOT NULL,
    "eventVersion" INTEGER NOT NULL DEFAULT 1,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "correlationId" TEXT,
    "actorType" TEXT,
    "actorId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "OutboxEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_account_status_history_driverId_occurredAt_idx" ON "driver_account_status_history"("driverId", "occurredAt");

-- CreateIndex
CREATE INDEX "outbox_events_status_availableAt_idx" ON "outbox_events"("status", "availableAt");

-- CreateIndex
CREATE INDEX "outbox_events_aggregateType_aggregateId_idx" ON "outbox_events"("aggregateType", "aggregateId");

-- CreateIndex
CREATE INDEX "driver_profiles_accountStatus_idx" ON "driver_profiles"("accountStatus");


-- ── Backfill ──────────────────────────────────────────────────────────────────
-- Drivers who can work today keep working: an ACTIVE account with no unfinished registration is
-- ACTIVE. Only registrations started and not completed stay PENDING_ACTIVATION.
UPDATE "driver_profiles" d SET
  "accountStatus" = (CASE
    WHEN u."status" = 'SUSPENDED' THEN 'SUSPENDED'
    WHEN u."status" IN ('DEACTIVATED', 'DELETED_ANONYMIZED') OR u."isDeleted" OR d."isDeleted"
      THEN 'DEACTIVATED'
    WHEN u."status" = 'ACTIVE' AND r."id" IS NULL THEN 'ACTIVE'
    ELSE 'PENDING_ACTIVATION' END)::"DriverAccountStatus",
  "statusSource" = (CASE
    WHEN u."status" IN ('SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED') OR u."isDeleted"
      THEN 'USER_CASCADE'
    ELSE 'SYSTEM' END)::"DriverStatusSource",
  "activatedAt" = CASE WHEN u."status" <> 'PENDING_VERIFICATION' AND r."id" IS NULL THEN now() END
FROM "users" u, "driver_profiles" self
LEFT JOIN "driver_registrations" r
  ON r."driverProfileId" = self."id" AND r."status" <> 'COMPLETED'
WHERE u."id" = d."userId" AND self."id" = d."id";

UPDATE "driver_profiles" d
   SET "profileLockedAt" = COALESCE(r."submittedAt", r."completedAt", now())
  FROM "driver_registrations" r
 WHERE r."driverProfileId" = d."id" AND r."status" IN ('SUBMITTED', 'COMPLETED');

INSERT INTO "driver_account_status_history"
  ("driverId", "toStatus", "statusSource", "transitionCode")
SELECT "id", "accountStatus", "statusSource", 'D1' FROM "driver_profiles";

-- ── History and events ────────────────────────────────────────────────────────

-- Every status change, whichever code path made it, writes its history row and its event in the same
-- transaction.
CREATE OR REPLACE FUNCTION driver_account_status_record() RETURNS trigger AS $$
DECLARE
  previous "DriverAccountStatus";
  code text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    code := 'D1';
  ELSE
    previous := OLD."accountStatus";
    IF previous = NEW."accountStatus" THEN
      RETURN NULL;
    END IF;
    code := CASE
      WHEN NEW."accountStatus" = 'DELETED_ANONYMIZED' THEN 'D16'
      WHEN NEW."statusSource" = 'ERASURE' THEN 'D15'
      WHEN NEW."accountStatus" = 'SUSPENDED' THEN
        CASE WHEN NEW."statusSource" = 'USER_CASCADE' THEN 'D6' ELSE 'D3' END
      WHEN NEW."accountStatus" = 'DEACTIVATED' THEN
        CASE NEW."statusSource" WHEN 'USER_CASCADE' THEN 'D8' WHEN 'SELF' THEN 'D9'
                                WHEN 'ROLE_REVOKED' THEN 'D13' ELSE 'D10' END
      -- What is left activates or restores.
      WHEN OLD."statusSource" = 'ROLE_REVOKED' THEN 'D14'
      WHEN NEW."statusSource" = 'USER_CASCADE' THEN 'D7'
      WHEN previous = 'PENDING_ACTIVATION' THEN 'D2'
      WHEN previous = 'SUSPENDED' THEN
        CASE WHEN NEW."accountStatus" = 'ACTIVE' THEN 'D4' ELSE 'D5' END
      ELSE CASE NEW."statusSource" WHEN 'SELF' THEN 'D11' ELSE 'D12' END
    END;
  END IF;

  INSERT INTO "driver_account_status_history"
    ("driverId", "fromStatus", "toStatus", "statusSource", "statusReasonCode", "actorUserId",
     "transitionCode")
  VALUES (NEW."id", previous, NEW."accountStatus", NEW."statusSource", NEW."statusReasonCode",
          NEW."statusChangedByUserId", code);

  INSERT INTO "outbox_events"
    ("eventName", "aggregateType", "aggregateId", "actorType", "actorId", "correlationId",
     "payload")
  VALUES (
    'driver.account.status.changed', 'DRIVER', NEW."id",
    CASE NEW."statusSource" WHEN 'ADMIN' THEN 'ADMIN' WHEN 'SELF' THEN 'DRIVER' ELSE 'SYSTEM' END,
    NEW."statusChangedByUserId",
    NULLIF(current_setting('app.correlation_id', true), ''),
    jsonb_build_object(
      'driverId', NEW."id", 'userId', NEW."userId", 'fromStatus', previous,
      'toStatus', NEW."accountStatus", 'statusSource', NEW."statusSource",
      'statusReasonCode', NEW."statusReasonCode", 'actorUserId', NEW."statusChangedByUserId",
      'transitionCode', code, 'version', NEW."version"));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_account_status_record_trg"
  AFTER INSERT OR UPDATE OF "accountStatus" ON "driver_profiles"
  FOR EACH ROW EXECUTE FUNCTION driver_account_status_record();

CREATE OR REPLACE FUNCTION driver_account_status_history_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'driver_account_status_history is append-only'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_account_status_history_append_only_trg"
  BEFORE UPDATE OR DELETE ON "driver_account_status_history"
  FOR EACH ROW EXECUTE FUNCTION driver_account_status_history_append_only();

-- ── Following the User, the role and the registration ─────────────────────────

CREATE OR REPLACE FUNCTION driver_profiles_initial_state() RETURNS trigger AS $$
DECLARE
  owner_status "UserStatus";
BEGIN
  SELECT "status" INTO owner_status FROM "users" WHERE "id" = NEW."userId";
  IF NEW."accountStatus" = 'PENDING_ACTIVATION' AND NEW."statusSource" = 'SYSTEM'
     AND owner_status IN ('SUSPENDED', 'DEACTIVATED') THEN
    NEW."accountStatus" := owner_status::text::"DriverAccountStatus";
    NEW."statusSource" := 'USER_CASCADE';
  END IF;
  IF NEW."accountStatus" = 'ACTIVE' AND NEW."activatedAt" IS NULL THEN
    NEW."activatedAt" := now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_profiles_initial_state_trg"
  BEFORE INSERT ON "driver_profiles"
  FOR EACH ROW EXECUTE FUNCTION driver_profiles_initial_state();

-- D2: a completed registration of an ACTIVE User activates the account.
CREATE OR REPLACE FUNCTION driver_account_activate(p_driver_id text) RETURNS void AS $$
BEGIN
  UPDATE "driver_profiles" d
     SET "accountStatus" = 'ACTIVE', "statusSource" = 'SYSTEM',
         "statusReasonCode" = 'REGISTRATION_COMPLETED', "statusChangedAt" = now(),
         "statusChangedByUserId" = NULL, "activatedAt" = now(), "version" = d."version" + 1,
         "updatedAt" = now()
   WHERE d."id" = p_driver_id
     AND d."accountStatus" = 'PENDING_ACTIVATION'
     AND EXISTS (SELECT 1 FROM "driver_registrations" r
                  WHERE r."driverProfileId" = d."id" AND r."status" = 'COMPLETED')
     AND EXISTS (SELECT 1 FROM "users" u
                  WHERE u."id" = d."userId" AND u."status" = 'ACTIVE' AND NOT u."isDeleted")
     AND EXISTS (SELECT 1 FROM "user_role_bindings" b
                  WHERE b."userId" = d."userId" AND b."role" = 'DRIVER' AND b."revokedAt" IS NULL);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION driver_registrations_activate() RETURNS trigger AS $$
BEGIN
  PERFORM driver_account_activate(NEW."driverProfileId");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_registrations_activate_trg"
  AFTER INSERT OR UPDATE OF "status" ON "driver_registrations"
  FOR EACH ROW WHEN (NEW."status" = 'COMPLETED')
  EXECUTE FUNCTION driver_registrations_activate();

-- Cascade of the User status (spec 4A.6). It lifts only what it set itself.
CREATE OR REPLACE FUNCTION users_status_driver_cascade() RETURNS trigger AS $$
DECLARE
  driver_id text;
BEGIN
  IF NEW."status" = 'ACTIVE' THEN
    UPDATE "driver_profiles" d
       SET "accountStatus" = (CASE WHEN d."activatedAt" IS NOT NULL THEN 'ACTIVE'
                                   ELSE 'PENDING_ACTIVATION' END)::"DriverAccountStatus",
           "statusSource" = 'USER_CASCADE', "statusReasonCode" = 'USER_REACTIVATED',
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "deactivatedAt" = NULL,
           "version" = d."version" + 1, "updatedAt" = now()
     WHERE d."userId" = NEW."id" AND d."statusSource" = 'USER_CASCADE'
       AND d."accountStatus" IN ('SUSPENDED', 'DEACTIVATED');
    SELECT "id" INTO driver_id FROM "driver_profiles" WHERE "userId" = NEW."id";
    IF FOUND THEN
      PERFORM driver_account_activate(driver_id);
    END IF;
  ELSIF NEW."status" IN ('SUSPENDED', 'DEACTIVATED') THEN
    UPDATE "driver_profiles" d
       SET "accountStatus" = NEW."status"::text::"DriverAccountStatus",
           "statusSource" = 'USER_CASCADE',
           "statusReasonCode" = (CASE NEW."status" WHEN 'SUSPENDED' THEN 'USER_SUSPENDED'
                                 ELSE 'USER_DEACTIVATED' END)::"DriverStatusReasonCode",
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL,
           "deactivatedAt" = CASE WHEN NEW."status" = 'DEACTIVATED' THEN now() END,
           "version" = d."version" + 1, "updatedAt" = now()
     WHERE d."userId" = NEW."id" AND d."accountStatus" IN ('PENDING_ACTIVATION', 'ACTIVE');
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "users_status_driver_cascade_trg"
  AFTER UPDATE OF "status" ON "users"
  FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION users_status_driver_cascade();

-- Revoking the DRIVER role deactivates the account (D13); granting it again restores it (D14).
CREATE OR REPLACE FUNCTION user_role_bindings_driver_cascade() RETURNS trigger AS $$
BEGIN
  IF NEW."revokedAt" IS NOT NULL AND OLD."revokedAt" IS NULL THEN
    UPDATE "driver_profiles" d
       SET "accountStatus" = 'DEACTIVATED', "statusSource" = 'ROLE_REVOKED',
           "statusReasonCode" = 'ROLE_REVOKED', "statusChangedAt" = now(),
           "statusChangedByUserId" = NULL, "deactivatedAt" = now(), "version" = d."version" + 1,
           "updatedAt" = now()
     WHERE d."userId" = NEW."userId"
       AND d."accountStatus" IN ('PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED');
  ELSIF NEW."revokedAt" IS NULL AND OLD."revokedAt" IS NOT NULL THEN
    UPDATE "driver_profiles" d
       SET "accountStatus" = (CASE WHEN d."activatedAt" IS NOT NULL THEN 'ACTIVE'
                                   ELSE 'PENDING_ACTIVATION' END)::"DriverAccountStatus",
           "statusSource" = 'SYSTEM', "statusReasonCode" = 'ROLE_RESTORED',
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "deactivatedAt" = NULL,
           "version" = d."version" + 1, "updatedAt" = now()
      FROM "users" u
     WHERE u."id" = d."userId" AND u."status" = 'ACTIVE' AND d."userId" = NEW."userId"
       AND d."accountStatus" = 'DEACTIVATED' AND d."statusSource" = 'ROLE_REVOKED';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "user_role_bindings_driver_cascade_trg"
  AFTER UPDATE OF "revokedAt" ON "user_role_bindings"
  FOR EACH ROW WHEN (NEW."role" = 'DRIVER')
  EXECUTE FUNCTION user_role_bindings_driver_cascade();
