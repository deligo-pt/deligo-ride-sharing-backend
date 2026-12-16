SET lock_timeout = '5s';

-- Second factor for administrators (Authentication spec 4.4).
CREATE TYPE "MfaMethod" AS ENUM ('TOTP', 'WEBAUTHN');
CREATE TYPE "MfaCredentialStatus" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED');

CREATE TABLE "mfa_credentials" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "method" "MfaMethod" NOT NULL,
    "status" "MfaCredentialStatus" NOT NULL DEFAULT 'PENDING',
    "secretEncrypted" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedStep" INTEGER,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mfa_credentials_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "mfa_credentials_userId_status_idx" ON "mfa_credentials"("userId", "status");
CREATE UNIQUE INDEX "mfa_credentials_one_active_key"
    ON "mfa_credentials"("userId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "mfa_credentials_one_pending_key"
    ON "mfa_credentials"("userId") WHERE "status" = 'PENDING';
ALTER TABLE "mfa_credentials" ADD CONSTRAINT "mfa_credentials_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "mfa_recovery_codes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "mfa_recovery_codes_userId_codeHash_key"
    ON "mfa_recovery_codes"("userId", "codeHash");
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Admin session limits. Existing sessions take their own times, not the time of this migration.
ALTER TABLE "sessions"
    ADD COLUMN "authenticatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "mfaVerifiedAt" TIMESTAMP(3),
    ADD COLUMN "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "sessions" SET "authenticatedAt" = "createdAt", "lastActiveAt" = "updatedAt";

-- `user.status.changed` (Event Catalogue). Account status is written from several places, so the
-- database emits the event: it commits with the change and no writer can forget it.
CREATE OR REPLACE FUNCTION users_status_changed_event() RETURNS trigger AS $$
BEGIN
  INSERT INTO "outbox_events"
    ("eventName", "aggregateType", "aggregateId", "correlationId", "actorType", "actorId", "payload")
  VALUES (
    'user.status.changed', 'USER', NEW."id",
    NULLIF(current_setting('app.correlation_id', true), ''),
    CASE WHEN NEW."statusChangedByUserId" IS NULL THEN 'SYSTEM' ELSE 'USER' END,
    NEW."statusChangedByUserId",
    jsonb_build_object(
      'userId', NEW."id", 'fromStatus', OLD."status", 'toStatus', NEW."status",
      'actorUserId', NEW."statusChangedByUserId", 'reasonCode', NULL, 'version', NEW."version"));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "users_status_changed_event_trg"
  AFTER UPDATE OF "status" ON "users"
  FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION users_status_changed_event();

-- `customer.status.changed` for the changes the database itself cascades onto a Customer. Changes
-- made by the Customer module publish their own event.
CREATE OR REPLACE FUNCTION customer_status_changed_event(
  p_customer customer_profiles, p_from "CustomerAccountStatus") RETURNS void AS $$
BEGIN
  INSERT INTO "outbox_events"
    ("eventName", "aggregateType", "aggregateId", "correlationId", "actorType", "payload")
  VALUES (
    'customer.status.changed', 'CUSTOMER', p_customer."id",
    NULLIF(current_setting('app.correlation_id', true), ''), 'SYSTEM',
    jsonb_build_object(
      'customerId', p_customer."id", 'userId', p_customer."userId",
      'fromStatus', p_from, 'toStatus', p_customer."accountStatus",
      'statusSource', p_customer."statusSource",
      'statusReasonCode', p_customer."statusReasonCode", 'version', p_customer."version"));
END;
$$ LANGUAGE plpgsql;

-- Same rules as before (M5); each changed Customer now also emits its event.
CREATE OR REPLACE FUNCTION users_status_customer_cascade() RETURNS trigger AS $$
DECLARE
  previous "CustomerAccountStatus";
  changed customer_profiles%ROWTYPE;
BEGIN
  SELECT "accountStatus" INTO previous
    FROM "customer_profiles" WHERE "userId" = NEW."id" FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW."status" = 'ACTIVE' THEN
    UPDATE "customer_profiles"
       SET "accountStatus" = 'ACTIVE', "statusSource" = 'SYSTEM', "statusReasonCode" = NULL,
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "version" = "version" + 1,
           "updatedAt" = now()
     WHERE "userId" = NEW."id"
       AND ("accountStatus" = 'PENDING_VERIFICATION'
            OR ("accountStatus" IN ('SUSPENDED', 'DEACTIVATED') AND "statusSource" = 'USER_CASCADE'))
     RETURNING * INTO changed;
  ELSIF NEW."status" IN ('SUSPENDED', 'DEACTIVATED') THEN
    UPDATE "customer_profiles"
       SET "accountStatus" = NEW."status"::text::"CustomerAccountStatus",
           "statusSource" = 'USER_CASCADE', "statusReasonCode" = NULL,
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "version" = "version" + 1,
           "updatedAt" = now()
     WHERE "userId" = NEW."id" AND "accountStatus" IN ('PENDING_VERIFICATION', 'ACTIVE')
     RETURNING * INTO changed;
  END IF;

  IF changed."id" IS NOT NULL AND changed."accountStatus" IS DISTINCT FROM previous THEN
    PERFORM customer_status_changed_event(changed, previous);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION user_role_bindings_customer_cascade() RETURNS trigger AS $$
DECLARE
  previous "CustomerAccountStatus";
  changed customer_profiles%ROWTYPE;
BEGIN
  SELECT "accountStatus" INTO previous
    FROM "customer_profiles" WHERE "userId" = NEW."userId" FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW."revokedAt" IS NOT NULL AND OLD."revokedAt" IS NULL THEN
    UPDATE "customer_profiles"
       SET "accountStatus" = 'DEACTIVATED', "statusSource" = 'ROLE_REVOKED',
           "statusReasonCode" = NULL, "statusChangedAt" = now(), "statusChangedByUserId" = NULL,
           "version" = "version" + 1, "updatedAt" = now()
     WHERE "userId" = NEW."userId"
       AND "accountStatus" IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED')
     RETURNING * INTO changed;
  ELSIF NEW."revokedAt" IS NULL AND OLD."revokedAt" IS NOT NULL THEN
    UPDATE "customer_profiles" c
       SET "accountStatus" = CASE WHEN u."status" = 'ACTIVE' THEN 'ACTIVE'
                                  ELSE 'PENDING_VERIFICATION' END::"CustomerAccountStatus",
           "statusSource" = 'SYSTEM', "statusChangedAt" = now(), "statusChangedByUserId" = NULL,
           "version" = c."version" + 1, "updatedAt" = now()
      FROM "users" u
     WHERE u."id" = c."userId" AND c."userId" = NEW."userId"
       AND c."accountStatus" = 'DEACTIVATED' AND c."statusSource" = 'ROLE_REVOKED'
     RETURNING c.* INTO changed;
  END IF;

  IF changed."id" IS NOT NULL AND changed."accountStatus" IS DISTINCT FROM previous THEN
    PERFORM customer_status_changed_event(changed, previous);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

RESET lock_timeout;
