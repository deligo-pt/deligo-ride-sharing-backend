-- M5: Customer Management. `customer_profiles` keeps its name and becomes the `Customer`.
-- CreateEnum
CREATE TYPE "CustomerAccountStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED');

-- CreateEnum
CREATE TYPE "CustomerStatusSource" AS ENUM ('SELF', 'ADMIN', 'USER_CASCADE', 'SYSTEM', 'ROLE_REVOKED', 'ERASURE');

-- CreateEnum
CREATE TYPE "AddressLabelType" AS ENUM ('HOME', 'WORK', 'FAVORITE');

-- CreateEnum
CREATE TYPE "EmergencyContactRelationship" AS ENUM ('SPOUSE_OR_PARTNER', 'PARENT', 'CHILD', 'SIBLING', 'FRIEND', 'COLLEAGUE', 'OTHER');

-- CreateEnum
CREATE TYPE "SupportedLocale" AS ENUM ('pt-PT', 'en');

-- CreateEnum
CREATE TYPE "AccessibilityNeed" AS ENUM ('WHEELCHAIR_USER', 'MOBILITY_ASSISTANCE', 'ASSISTANCE_ANIMAL', 'VISUAL_IMPAIRMENT', 'HEARING_IMPAIRMENT', 'OTHER_SUPPORT_NEEDED');

-- CreateEnum
CREATE TYPE "ReceiptDeliveryChannel" AS ENUM ('EMAIL', 'IN_APP_ONLY');

-- AlterTable
ALTER TABLE "customer_profiles" ADD COLUMN     "accountStatus" "CustomerAccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
ADD COLUMN     "anonymizedAt" TIMESTAMP(3),
ADD COLUMN     "customerReference" TEXT NOT NULL DEFAULT ('CUS-'::text || upper("substring"(replace((gen_random_uuid())::text, '-'::text, ''::text), 1, 12))),
ADD COLUMN     "firstName" TEXT,
ADD COLUMN     "lastName" TEXT,
ADD COLUMN     "profileCompletedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "statusChangedByUserId" TEXT,
ADD COLUMN     "statusReasonCode" TEXT,
ADD COLUMN     "statusSource" "CustomerStatusSource" NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "emergency_contacts" ADD COLUMN     "attestedAt" TIMESTAMP(3),
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "isPrimary" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notifiedAt" TIMESTAMP(3),
ADD COLUMN     "phoneLast4" TEXT,
ADD COLUMN     "phoneNumberEncrypted" TEXT,
ADD COLUMN     "phoneNumberHash" TEXT,
ADD COLUMN     "relationship" "EmergencyContactRelationship",
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "phoneNumber" DROP NOT NULL;

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "labelType" "AddressLabelType" NOT NULL,
    "label" TEXT,
    "formattedAddress" TEXT NOT NULL,
    "locality" TEXT,
    "postalCode" TEXT,
    "countryCode" TEXT NOT NULL DEFAULT 'PT',
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "placeReference" TEXT,
    "additionalInfo" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_preferences" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "customerId" TEXT NOT NULL,
    "language" "SupportedLocale" NOT NULL DEFAULT 'pt-PT',
    "accessibilityNeeds" "AccessibilityNeed"[] DEFAULT ARRAY[]::"AccessibilityNeed"[],
    "preferredVehicleCategory" TEXT,
    "receiptDelivery" "ReceiptDeliveryChannel" NOT NULL DEFAULT 'EMAIL',
    "defaultRideInstructions" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_addresses_customerId_idx" ON "customer_addresses"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_preferences_customerId_key" ON "customer_preferences"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_profiles_customerReference_key" ON "customer_profiles"("customerReference");

-- CreateIndex
CREATE INDEX "customer_profiles_accountStatus_createdAt_idx" ON "customer_profiles"("accountStatus", "createdAt");

-- CreateIndex
CREATE INDEX "customer_profiles_statusSource_idx" ON "customer_profiles"("statusSource");

-- CreateIndex
CREATE INDEX "emergency_contacts_customerId_idx" ON "emergency_contacts"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_contacts_customerId_phoneNumberHash_key" ON "emergency_contacts"("customerId", "phoneNumberHash");

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_preferences" ADD CONSTRAINT "customer_preferences_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Backfill ──────────────────────────────────────────────────────────────────

UPDATE "customer_profiles" c
   SET "firstName" = NULLIF(btrim(u."firstName"), ''),
       "lastName" = NULLIF(btrim(u."lastName"), ''),
       "accountStatus" = CASE
         WHEN u."isDeleted" THEN 'DEACTIVATED'
         WHEN u."status" = 'ACTIVE' THEN 'ACTIVE'
         WHEN u."status" = 'SUSPENDED' THEN 'SUSPENDED'
         WHEN u."status" = 'DEACTIVATED' THEN 'DEACTIVATED'
         ELSE 'PENDING_VERIFICATION'
       END::"CustomerAccountStatus",
       "statusSource" = CASE
         WHEN u."isDeleted" THEN 'SYSTEM'
         WHEN u."status" IN ('SUSPENDED', 'DEACTIVATED') THEN 'USER_CASCADE'
         ELSE 'SYSTEM'
       END::"CustomerStatusSource"
  FROM "users" u
 WHERE u."id" = c."userId";

-- Invariant I1: every live CUSTOMER binding has a Customer.
INSERT INTO "customer_profiles" ("id", "userId", "firstName", "lastName", "accountStatus", "statusSource", "updatedAt")
SELECT gen_random_uuid()::text, u."id", NULLIF(btrim(u."firstName"), ''), NULLIF(btrim(u."lastName"), ''),
       CASE u."status" WHEN 'ACTIVE' THEN 'ACTIVE' WHEN 'SUSPENDED' THEN 'SUSPENDED'
                       WHEN 'DEACTIVATED' THEN 'DEACTIVATED' ELSE 'PENDING_VERIFICATION' END::"CustomerAccountStatus",
       CASE WHEN u."status" IN ('SUSPENDED', 'DEACTIVATED') THEN 'USER_CASCADE' ELSE 'SYSTEM' END::"CustomerStatusSource",
       now()
  FROM "user_role_bindings" b
  JOIN "users" u ON u."id" = b."userId"
 WHERE b."role" = 'CUSTOMER' AND b."revokedAt" IS NULL AND NOT u."isDeleted"
   AND u."status" <> 'DELETED_ANONYMIZED'
   AND NOT EXISTS (SELECT 1 FROM "customer_profiles" c WHERE c."userId" = u."id");

INSERT INTO "customer_preferences" ("customerId", "language")
SELECT c."id", CASE u."preferredLanguage" WHEN 'PT' THEN 'pt-PT' ELSE 'en' END::"SupportedLocale"
  FROM "customer_profiles" c
  JOIN "users" u ON u."id" = c."userId"
ON CONFLICT ("customerId") DO NOTHING;

-- ── Constraints Prisma does not declare ───────────────────────────────────────

ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_anonymized_chk" CHECK (
  "accountStatus" <> 'DELETED_ANONYMIZED'
  OR ("firstName" IS NULL AND "lastName" IS NULL AND "anonymizedAt" IS NOT NULL)
);

ALTER TABLE "customer_addresses"
  ADD CONSTRAINT "customer_addresses_latitude_chk" CHECK ("latitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "customer_addresses_longitude_chk" CHECK ("longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "customer_addresses_label_chk" CHECK (
    ("labelType" = 'FAVORITE') = ("label" IS NOT NULL)
  ),
  ADD CONSTRAINT "customer_addresses_postal_code_chk" CHECK (
    "postalCode" IS NULL OR "postalCode" ~ '^[0-9]{4}-[0-9]{3}$'
  );
CREATE UNIQUE INDEX "customer_addresses_one_default_key"
  ON "customer_addresses" ("customerId") WHERE "isDefault";
CREATE UNIQUE INDEX "customer_addresses_one_home_work_key"
  ON "customer_addresses" ("customerId", "labelType") WHERE "labelType" IN ('HOME', 'WORK');

ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_number_chk" CHECK (
  "phoneNumber" IS NOT NULL OR "phoneNumberEncrypted" IS NOT NULL
);
CREATE UNIQUE INDEX "emergency_contacts_one_primary_key"
  ON "emergency_contacts" ("customerId") WHERE "isPrimary";

-- ── Triggers ──────────────────────────────────────────────────────────────────

-- A new Customer takes its standing and name from the User, whichever code path inserted it.
CREATE OR REPLACE FUNCTION customer_profiles_initial_state() RETURNS trigger AS $$
DECLARE
  owner RECORD;
BEGIN
  SELECT "status", "firstName", "lastName" INTO owner FROM "users" WHERE "id" = NEW."userId";
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NEW."accountStatus" = 'PENDING_VERIFICATION' AND NEW."statusSource" = 'SYSTEM' THEN
    IF owner."status" = 'ACTIVE' THEN
      NEW."accountStatus" := 'ACTIVE';
    ELSIF owner."status" IN ('SUSPENDED', 'DEACTIVATED') THEN
      NEW."accountStatus" := owner."status"::text::"CustomerAccountStatus";
      NEW."statusSource" := 'USER_CASCADE';
    END IF;
  END IF;
  NEW."firstName" := COALESCE(NEW."firstName", NULLIF(btrim(owner."firstName"), ''));
  NEW."lastName" := COALESCE(NEW."lastName", NULLIF(btrim(owner."lastName"), ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "customer_profiles_initial_state_trg"
  BEFORE INSERT ON "customer_profiles"
  FOR EACH ROW EXECUTE FUNCTION customer_profiles_initial_state();

-- Invariant I1: one CustomerPreference per Customer.
CREATE OR REPLACE FUNCTION customer_profiles_default_preference() RETURNS trigger AS $$
BEGIN
  INSERT INTO "customer_preferences" ("customerId", "language")
  SELECT NEW."id", CASE u."preferredLanguage" WHEN 'PT' THEN 'pt-PT' ELSE 'en' END::"SupportedLocale"
    FROM "users" u WHERE u."id" = NEW."userId"
  ON CONFLICT ("customerId") DO NOTHING;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "customer_profiles_default_preference_trg"
  AFTER INSERT ON "customer_profiles"
  FOR EACH ROW EXECUTE FUNCTION customer_profiles_default_preference();

-- Cascade of the User status (spec 3.3). It never lifts a status the Customer module set itself.
CREATE OR REPLACE FUNCTION users_status_customer_cascade() RETURNS trigger AS $$
DECLARE
  target "CustomerAccountStatus";
BEGIN
  IF NEW."status" = 'ACTIVE' THEN
    UPDATE "customer_profiles"
       SET "accountStatus" = 'ACTIVE', "statusSource" = 'SYSTEM', "statusReasonCode" = NULL,
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "version" = "version" + 1,
           "updatedAt" = now()
     WHERE "userId" = NEW."id"
       AND ("accountStatus" = 'PENDING_VERIFICATION'
            OR ("accountStatus" IN ('SUSPENDED', 'DEACTIVATED') AND "statusSource" = 'USER_CASCADE'));
  ELSIF NEW."status" IN ('SUSPENDED', 'DEACTIVATED') THEN
    target := NEW."status"::text::"CustomerAccountStatus";
    UPDATE "customer_profiles"
       SET "accountStatus" = target, "statusSource" = 'USER_CASCADE', "statusReasonCode" = NULL,
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "version" = "version" + 1,
           "updatedAt" = now()
     WHERE "userId" = NEW."id" AND "accountStatus" IN ('PENDING_VERIFICATION', 'ACTIVE');
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "users_status_customer_cascade_trg"
  AFTER UPDATE OF "status" ON "users"
  FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION users_status_customer_cascade();

-- Revoking the CUSTOMER role deactivates the Customer (C13); granting it again restores it (C14).
CREATE OR REPLACE FUNCTION user_role_bindings_customer_cascade() RETURNS trigger AS $$
BEGIN
  IF NEW."revokedAt" IS NOT NULL AND OLD."revokedAt" IS NULL THEN
    UPDATE "customer_profiles"
       SET "accountStatus" = 'DEACTIVATED', "statusSource" = 'ROLE_REVOKED', "statusReasonCode" = NULL,
           "statusChangedAt" = now(), "statusChangedByUserId" = NULL, "version" = "version" + 1,
           "updatedAt" = now()
     WHERE "userId" = NEW."userId"
       AND "accountStatus" IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED');
  ELSIF NEW."revokedAt" IS NULL AND OLD."revokedAt" IS NOT NULL THEN
    UPDATE "customer_profiles" c
       SET "accountStatus" = CASE WHEN u."status" = 'ACTIVE' THEN 'ACTIVE'
                                  ELSE 'PENDING_VERIFICATION' END::"CustomerAccountStatus",
           "statusSource" = 'SYSTEM', "statusChangedAt" = now(), "statusChangedByUserId" = NULL,
           "version" = c."version" + 1, "updatedAt" = now()
      FROM "users" u
     WHERE u."id" = c."userId" AND c."userId" = NEW."userId"
       AND c."accountStatus" = 'DEACTIVATED' AND c."statusSource" = 'ROLE_REVOKED';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "user_role_bindings_customer_cascade_trg"
  AFTER UPDATE OF "revokedAt" ON "user_role_bindings"
  FOR EACH ROW WHEN (NEW."role" = 'CUSTOMER')
  EXECUTE FUNCTION user_role_bindings_customer_cascade();

-- Automatic provisioning when the CUSTOMER role is bound to an account that already exists. Sign-up
-- creates the Customer itself, in the same transaction as the User.
CREATE OR REPLACE FUNCTION customer_provision(p_user_id text) RETURNS void AS $$
BEGIN
  INSERT INTO "customer_profiles" ("id", "userId", "updatedAt")
  VALUES (gen_random_uuid()::text, p_user_id, now())
  ON CONFLICT ("userId") DO NOTHING;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION users_role_customer_provision() RETURNS trigger AS $$
BEGIN
  PERFORM customer_provision(NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "users_role_customer_provision_trg"
  AFTER UPDATE OF "role" ON "users"
  FOR EACH ROW WHEN (NEW."role" = 'CUSTOMER' AND OLD."role" IS DISTINCT FROM NEW."role")
  EXECUTE FUNCTION users_role_customer_provision();

CREATE OR REPLACE FUNCTION user_role_bindings_customer_provision() RETURNS trigger AS $$
BEGIN
  PERFORM customer_provision(NEW."userId");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "user_role_bindings_customer_provision_trg"
  AFTER INSERT ON "user_role_bindings"
  FOR EACH ROW WHEN (NEW."role" = 'CUSTOMER' AND NEW."revokedAt" IS NULL
                     AND NEW."grantSource" <> 'SYSTEM_BOOTSTRAP')
  EXECUTE FUNCTION user_role_bindings_customer_provision();
