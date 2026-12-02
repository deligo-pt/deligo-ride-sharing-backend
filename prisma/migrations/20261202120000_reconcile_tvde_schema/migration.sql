-- Sprint 1: reconcile the schema with the TVDE target architecture.
--
-- Forward-only and data-preserving. It never resets or recreates the database: every legacy row
-- is copied into its new home BEFORE the old structure is dropped, and the DO blocks below abort
-- (and so roll back this whole migration) if the copied row counts do not match.
--
-- What moves where:
--   A legacy FLEET_MANAGER account is turned into a TVDE_OPERATOR only when it is a genuine licensed
--   Operator business: it has a fleet_manager_profiles row with BOTH an IMT licence number and a NIF.
--   Such an account gets role TVDE_OPERATOR, a tvde_operators row and its documents.
--   Every other FLEET_MANAGER account keeps its role (it may be an individual appointed manager);
--   its legacy profile row is archived as JSON in legacy_fleet_manager_profiles so nothing is lost,
--   and accounts with partial business data need a manual review.
--   scripts/preview-fleet-manager-mapping.ts previews this decision read-only, account by account.
--   admin_profiles.accessLabel SUPER_ADMIN .. users.role SUPER_ADMIN (label becomes NULL);
--                                         SUPPORT / REGIONAL labels are kept
--   vehicles.driverProfileId ............ driver_vehicle_assignments (ACTIVE, history kept)
--   driver_documents vehicle registration/insurance -> vehicles.*DocumentUrl / *ExpiryDate
--
-- Legacy vehicles have no Operator yet, so vehicles."tvdeOperatorId" is nullable.
-- Take a backup of any shared database before applying this migration.

-- CreateEnum
CREATE TYPE "DriverOperatorAssociationStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AssociationInitiator" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "DriverVehicleAssignmentStatus" AS ENUM ('PENDING', 'ACTIVE', 'TERMINATED');

-- CreateEnum
CREATE TYPE "OperatorMemberStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "OperatorStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "OperatorDocumentType" AS ENUM ('COMPANY_REGISTRATION_CERTIFICATE', 'NIF_CERTIFICATE', 'IMT_LICENCE_CERTIFICATE', 'PROOF_OF_REGISTERED_ADDRESS', 'REPRESENTATIVE_AUTHORITY', 'REPRESENTATIVE_ID_FRONT', 'REPRESENTATIVE_ID_BACK', 'IBAN_PROOF', 'OPERATOR_LIABILITY_INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentVerificationStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'EXPIRED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "OperatorSignerType" AS ENUM ('MYSELF', 'AUTHORIZED_REPRESENTATIVE');


-- UserRole: add TVDE_OPERATOR and SUPER_ADMIN, drop the never-migrated MEMBER.
-- Done by swapping the type so the new values can be used further down in this same migration.
CREATE TYPE "UserRole_new" AS ENUM ('CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER', 'ADMIN', 'SUPER_ADMIN');
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "role" TYPE "UserRole_new" USING ("role"::text::"UserRole_new");
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
ALTER TYPE "UserRole_new" RENAME TO "UserRole";
DROP TYPE "UserRole_old";
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'CUSTOMER';


-- Vehicles: the columns that replace the one-to-one driver link.
ALTER TABLE "vehicles"
  ADD COLUMN "tvdeOperatorId" TEXT,
  ADD COLUMN "registrationDocumentUrl" TEXT,
  ADD COLUMN "insuranceDocumentUrl" TEXT;

-- CreateTable
CREATE TABLE "driver_operator_associations" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "status" "DriverOperatorAssociationStatus" NOT NULL DEFAULT 'PENDING',
    "initiatedBy" "AssociationInitiator" NOT NULL,
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "driverConsentAt" TIMESTAMP(3),
    "operatorApprovedAt" TIMESTAMP(3),
    "operatorApprovedById" TEXT,
    "activatedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "suspendedById" TEXT,
    "suspensionReason" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "terminatedAt" TIMESTAMP(3),
    "terminatedById" TEXT,
    "terminationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_operator_associations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_vehicle_assignments" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "status" "DriverVehicleAssignmentStatus" NOT NULL DEFAULT 'PENDING',
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "terminatedAt" TIMESTAMP(3),
    "terminatedById" TEXT,
    "terminationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_vehicle_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_members" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "status" "OperatorMemberStatus" NOT NULL DEFAULT 'PENDING',
    "previousStatus" "OperatorMemberStatus",
    "invitedById" TEXT,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "removalReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tvde_operators" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingName" TEXT,
    "legalCompanyName" TEXT,
    "companyRegistrationNum" TEXT,
    "nif" TEXT,
    "imtLicenceNumber" TEXT,
    "licenceIssuedAt" TIMESTAMP(3),
    "licenceExpiresAt" TIMESTAMP(3),
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "photoUrl" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "street" TEXT,
    "city" TEXT,
    "district" TEXT,
    "state" TEXT,
    "postalCode" TEXT,
    "country" TEXT,
    "accountHolderName" TEXT,
    "iban" TEXT,
    "signerType" "OperatorSignerType",
    "representativeName" TEXT,
    "representativeEmail" TEXT,
    "representativePhone" TEXT,
    "representativeRole" TEXT,
    "representativeIdNumber" TEXT,
    "signatureUrl" TEXT,
    "termsAcceptedAt" TIMESTAMP(3),
    "privacyAcceptedAt" TIMESTAMP(3),
    "status" "OperatorStatus" NOT NULL DEFAULT 'DRAFT',
    "previousStatus" "OperatorStatus",
    "rejectionReason" TEXT,
    "suspensionReason" TEXT,
    "adminNote" TEXT,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "nextReverificationAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tvde_operators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tvde_operator_documents" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "type" "OperatorDocumentType" NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "uploadedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tvde_operator_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_operator_associations_driverProfileId_status_idx" ON "driver_operator_associations"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "driver_operator_associations_tvdeOperatorId_status_idx" ON "driver_operator_associations"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_driverProfileId_status_idx" ON "driver_vehicle_assignments"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_vehicleId_status_idx" ON "driver_vehicle_assignments"("vehicleId", "status");

-- CreateIndex
CREATE INDEX "operator_members_tvdeOperatorId_status_idx" ON "operator_members"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "operator_members_userId_status_idx" ON "operator_members"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_userId_key" ON "tvde_operators"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_companyRegistrationNum_key" ON "tvde_operators"("companyRegistrationNum");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_nif_key" ON "tvde_operators"("nif");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_imtLicenceNumber_key" ON "tvde_operators"("imtLicenceNumber");

-- CreateIndex
CREATE INDEX "tvde_operators_status_licenceExpiresAt_idx" ON "tvde_operators"("status", "licenceExpiresAt");

-- CreateIndex
CREATE INDEX "tvde_operators_status_nextReverificationAt_idx" ON "tvde_operators"("status", "nextReverificationAt");

-- CreateIndex
CREATE INDEX "tvde_operator_documents_operatorId_type_isCurrent_idx" ON "tvde_operator_documents"("operatorId", "type", "isCurrent");

-- CreateIndex
CREATE INDEX "tvde_operator_documents_status_expiresAt_idx" ON "tvde_operator_documents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operator_documents_operatorId_type_version_key" ON "tvde_operator_documents"("operatorId", "type", "version");

-- CreateIndex
CREATE INDEX "vehicles_tvdeOperatorId_approvalStatus_idx" ON "vehicles"("tvdeOperatorId", "approvalStatus");

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_operatorApprovedById_fkey" FOREIGN KEY ("operatorApprovedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_suspendedById_fkey" FOREIGN KEY ("suspendedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminatedById_fkey" FOREIGN KEY ("terminatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_terminatedById_fkey" FOREIGN KEY ("terminatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operators" ADD CONSTRAINT "tvde_operators_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operators" ADD CONSTRAINT "tvde_operators_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operator_documents" ADD CONSTRAINT "tvde_operator_documents_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operator_documents" ADD CONSTRAINT "tvde_operator_documents_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Archive for legacy fleet profiles that are not converted into Operators.
CREATE TABLE "legacy_fleet_manager_profiles" (
    "userId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_fleet_manager_profiles_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "legacy_fleet_manager_profiles" ADD CONSTRAINT "legacy_fleet_manager_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================================
-- DATA MIGRATION
-- ============================================================================================

-- The one rule that decides which legacy accounts become Operators (mirrored in the preview script):
-- the account is still a FLEET_MANAGER, and its profile has BOTH an IMT licence number and a NIF.
CREATE TEMP TABLE "_sprint1_genuine" AS
SELECT f."id" AS "profileId", f."userId"
FROM "fleet_manager_profiles" f
JOIN "users" u ON u."id" = f."userId" AND u."role"::text = 'FLEET_MANAGER'
WHERE nullif(btrim(f."licenseNumber"), '') IS NOT NULL
  AND nullif(btrim(f."nifNumber"), '') IS NOT NULL;

CREATE TEMP TABLE "_sprint1_expected" AS
SELECT
  (SELECT count(*) FROM "_sprint1_genuine") AS converted,
  (SELECT count(*) FROM "fleet_manager_profiles") - (SELECT count(*) FROM "_sprint1_genuine") AS archived,
  (SELECT count(*) FROM "users" WHERE "role"::text = 'FLEET_MANAGER')
    - (SELECT count(*) FROM "_sprint1_genuine") AS staying_fleet_managers,
  (SELECT count(*) FROM "vehicles") AS vehicles,
  (SELECT count(*) FROM "users") AS users,
  (SELECT count(*) FROM "admin_profiles") AS admin_profiles,
  (SELECT count(*) FROM "driver_profiles") AS driver_profiles,
  (SELECT count(*) FROM "fleet_manager_profiles" f
     JOIN "_sprint1_genuine" g ON g."profileId" = f."id", LATERAL (VALUES
      (f."businessLicenseUrl"), (f."idProofFrontUrl"), (f."idProofBackUrl"),
      (f."addressProofUrl"), (f."activityDocumentUrl"), (f."ibanProofUrl")) AS d(url)
    WHERE d.url IS NOT NULL) AS converted_documents;

-- 1. Operators from the genuine legacy profiles. The profile id is reused as the operator id.
INSERT INTO "tvde_operators" (
  "id", "userId", "tradingName", "legalCompanyName", "nif", "imtLicenceNumber", "licenceExpiresAt",
  "contactEmail", "contactPhone", "photoUrl",
  "latitude", "longitude", "street", "city", "district", "state", "postalCode", "country",
  "accountHolderName", "iban",
  "signerType", "representativeName", "representativeIdNumber", "signatureUrl",
  "termsAcceptedAt", "privacyAcceptedAt",
  "status", "previousStatus", "rejectionReason", "adminNote", "submittedAt", "reviewedAt", "reviewedById",
  "createdAt", "updatedAt"
)
SELECT
  f."id", f."userId", f."businessName", f."legalBusinessName", f."nifNumber", f."licenseNumber",
  f."businessLicenseExpiresAt",
  f."businessEmail", f."businessPhone", f."photoUrl",
  f."latitude", f."longitude", f."street", f."city", f."district", f."state", f."postalCode", f."country",
  f."accountHolderName", f."iban",
  f."signerType"::text::"OperatorSignerType", f."representativeName", f."representativeId", f."signatureUrl",
  f."termsAcceptedAt", f."privacyAcceptedAt",
  -- A soft-deleted profile becomes DEACTIVATED; the status it had is kept in "previousStatus".
  CASE WHEN f."isDeleted" THEN 'DEACTIVATED'::"OperatorStatus" ELSE
    CASE f."verificationStatus"::text
      WHEN 'PENDING_VERIFICATION' THEN 'DRAFT'
      ELSE f."verificationStatus"::text
    END::"OperatorStatus"
  END,
  CASE WHEN f."isDeleted" THEN
    CASE f."verificationStatus"::text WHEN 'PENDING_VERIFICATION' THEN 'DRAFT' ELSE f."verificationStatus"::text END::"OperatorStatus"
  WHEN f."previousVerificationStatus" IS NOT NULL THEN
    CASE f."previousVerificationStatus"::text WHEN 'PENDING_VERIFICATION' THEN 'DRAFT' ELSE f."previousVerificationStatus"::text END::"OperatorStatus"
  END,
  f."rejectionReason", f."adminNote", f."submittedAt", f."reviewedAt",
  -- legacy reviewedById had no foreign key; keep it only when it still points at a user
  (SELECT u."id" FROM "users" u WHERE u."id" = f."reviewedById"),
  f."createdAt", f."updatedAt"
FROM "fleet_manager_profiles" f
JOIN "_sprint1_genuine" g ON g."profileId" = f."id";

-- 2. Operator documents: one row per legacy document URL, keeping its expiry where there was one.
INSERT INTO "tvde_operator_documents" (
  "id", "operatorId", "type", "fileUrl", "version", "isCurrent", "status", "expiresAt",
  "uploadedById", "submittedAt", "reviewedById", "reviewedAt", "rejectionReason", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text, f."id", d."type", d."url", 1, true,
  CASE f."verificationStatus"::text
    WHEN 'APPROVED' THEN 'VERIFIED'
    WHEN 'REJECTED' THEN 'REJECTED'
    WHEN 'UNDER_REVIEW' THEN 'UNDER_REVIEW'
    ELSE 'SUBMITTED'
  END::"DocumentVerificationStatus",
  d."expires",
  f."userId", COALESCE(f."submittedAt", f."createdAt"),
  (SELECT u."id" FROM "users" u WHERE u."id" = f."reviewedById"),
  f."reviewedAt",
  CASE WHEN f."verificationStatus"::text = 'REJECTED' THEN f."rejectionReason" END,
  f."createdAt", f."updatedAt"
FROM "fleet_manager_profiles" f
JOIN "_sprint1_genuine" g ON g."profileId" = f."id"
CROSS JOIN LATERAL (VALUES
  ('IMT_LICENCE_CERTIFICATE'::"OperatorDocumentType", f."businessLicenseUrl", f."businessLicenseExpiresAt"),
  ('REPRESENTATIVE_ID_FRONT'::"OperatorDocumentType", f."idProofFrontUrl", f."idProofExpiresAt"),
  ('REPRESENTATIVE_ID_BACK'::"OperatorDocumentType", f."idProofBackUrl", f."idProofExpiresAt"),
  ('PROOF_OF_REGISTERED_ADDRESS'::"OperatorDocumentType", f."addressProofUrl", f."addressProofExpiresAt"),
  ('COMPANY_REGISTRATION_CERTIFICATE'::"OperatorDocumentType", f."activityDocumentUrl", f."activityDocumentExpiresAt"),
  ('IBAN_PROOF'::"OperatorDocumentType", f."ibanProofUrl", f."ibanProofExpiresAt")
) AS d("type", "url", "expires")
WHERE d."url" IS NOT NULL;

-- 3. Everything that is not converted keeps its role, and its whole legacy profile is archived.
INSERT INTO "legacy_fleet_manager_profiles" ("userId", "data")
SELECT f."userId", to_jsonb(f)
FROM "fleet_manager_profiles" f
WHERE NOT EXISTS (SELECT 1 FROM "_sprint1_genuine" g WHERE g."profileId" = f."id");

-- 4. Roles. Sessions of converted users are revoked so that they sign in again with the new role.
UPDATE "sessions" SET "isRevoked" = true, "revokedReason" = 'REVOKED'
WHERE "isRevoked" = false
  AND "userId" IN (SELECT "userId" FROM "_sprint1_genuine");

UPDATE "users" SET "role" = 'TVDE_OPERATOR'
WHERE "id" IN (SELECT "userId" FROM "_sprint1_genuine");

UPDATE "users" SET "role" = 'SUPER_ADMIN'
WHERE "role"::text = 'ADMIN'
  AND "id" IN (SELECT "userId" FROM "admin_profiles" WHERE "accessLabel"::text = 'SUPER_ADMIN');

-- 5. Vehicles: document links move off the driver's KYC row, and each existing driver-vehicle
-- pair becomes an ACTIVE assignment.
UPDATE "vehicles" v SET
  "registrationDocumentUrl" = d."vehicleRegistrationUrl",
  "insuranceDocumentUrl" = d."vehicleInsuranceUrl",
  "registrationExpiryDate" = COALESCE(v."registrationExpiryDate", d."vehicleRegistrationExpiresAt"),
  "insuranceExpiryDate" = COALESCE(v."insuranceExpiryDate", d."vehicleInsuranceExpiresAt")
FROM "driver_documents" d
WHERE d."driverProfileId" = v."driverProfileId";

INSERT INTO "driver_vehicle_assignments" (
  "id", "driverProfileId", "vehicleId", "status", "assignedById", "assignedAt", "activatedAt", "createdAt", "updatedAt"
)
SELECT gen_random_uuid()::text, v."driverProfileId", v."id", 'ACTIVE', dp."userId",
       v."createdAt", v."createdAt", v."createdAt", v."updatedAt"
FROM "vehicles" v
JOIN "driver_profiles" dp ON dp."id" = v."driverProfileId";

-- 6. Safety net: abort (rolling back everything above) if anything was lost.
DO $$
DECLARE e RECORD;
BEGIN
  SELECT * INTO e FROM "_sprint1_expected";

  IF (SELECT count(*) FROM "tvde_operators") <> e.converted THEN
    RAISE EXCEPTION 'Sprint 1 migration: % operators created for % genuine legacy businesses',
      (SELECT count(*) FROM "tvde_operators"), e.converted;
  END IF;
  IF (SELECT count(*) FROM "legacy_fleet_manager_profiles") <> e.archived THEN
    RAISE EXCEPTION 'Sprint 1 migration: legacy profile archive count mismatch';
  END IF;
  IF (SELECT count(*) FROM "users" WHERE "role"::text = 'FLEET_MANAGER') <> e.staying_fleet_managers THEN
    RAISE EXCEPTION 'Sprint 1 migration: unexpected number of FLEET_MANAGER users left';
  END IF;
  IF EXISTS (SELECT 1 FROM "users" u WHERE u."role"::text = 'TVDE_OPERATOR'
             AND NOT EXISTS (SELECT 1 FROM "tvde_operators" o WHERE o."userId" = u."id")) THEN
    RAISE EXCEPTION 'Sprint 1 migration: a TVDE_OPERATOR user has no operator';
  END IF;
  IF (SELECT count(*) FROM "tvde_operator_documents") <> e.converted_documents THEN
    RAISE EXCEPTION 'Sprint 1 migration: operator document count mismatch';
  END IF;
  IF (SELECT count(*) FROM "driver_vehicle_assignments") <> e.vehicles
     OR (SELECT count(*) FROM "vehicles") <> e.vehicles THEN
    RAISE EXCEPTION 'Sprint 1 migration: vehicle / assignment count mismatch';
  END IF;
  IF (SELECT count(*) FROM "users") <> e.users
     OR (SELECT count(*) FROM "admin_profiles") <> e.admin_profiles
     OR (SELECT count(*) FROM "driver_profiles") <> e.driver_profiles THEN
    RAISE EXCEPTION 'Sprint 1 migration: user or profile row count changed';
  END IF;
END $$;

DROP TABLE "_sprint1_expected";
DROP TABLE "_sprint1_genuine";

-- ============================================================================================
-- CONTRACT: drop what has been copied
-- ============================================================================================

ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_driverProfileId_fkey";
DROP INDEX "vehicles_driverProfileId_key";
ALTER TABLE "vehicles" DROP COLUMN "driverProfileId";

ALTER TABLE "driver_documents"
  DROP COLUMN "vehicleInsuranceExpiresAt",
  DROP COLUMN "vehicleInsuranceUrl",
  DROP COLUMN "vehicleRegistrationExpiresAt",
  DROP COLUMN "vehicleRegistrationUrl";

DROP TABLE "fleet_manager_profiles";
DROP TYPE "FleetSignerType";
DROP TYPE "FleetVerificationStatus";

-- AccessLabel: SUPER_ADMIN is now a UserRole, so the label loses that value (SUPPORT and REGIONAL stay).
CREATE TYPE "AccessLabel_new" AS ENUM ('SUPPORT', 'REGIONAL');
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" DROP DEFAULT;
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" DROP NOT NULL;
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" TYPE "AccessLabel_new"
  USING (CASE WHEN "accessLabel"::text = 'SUPER_ADMIN' THEN NULL ELSE "accessLabel"::text END::"AccessLabel_new");
ALTER TYPE "AccessLabel" RENAME TO "AccessLabel_old";
ALTER TYPE "AccessLabel_new" RENAME TO "AccessLabel";
DROP TYPE "AccessLabel_old";
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" SET DEFAULT 'SUPPORT';

-- ============================================================================================
-- Invariants that Prisma cannot express (partial unique indexes and a CHECK)
-- ============================================================================================

-- A user has at most one membership that is not REMOVED (REMOVED rows are history).
CREATE UNIQUE INDEX "operator_members_userId_live_key"
  ON "operator_members"("userId") WHERE "status" <> 'REMOVED';

-- At most one current version per operator document type.
CREATE UNIQUE INDEX "tvde_operator_documents_operatorId_type_current_key"
  ON "tvde_operator_documents"("operatorId", "type") WHERE "isCurrent";

-- A driver has one live (ACTIVE or SUSPENDED) operator association, and one pending request per operator.
CREATE UNIQUE INDEX "driver_operator_associations_driverProfileId_live_key"
  ON "driver_operator_associations"("driverProfileId") WHERE "status" IN ('ACTIVE', 'SUSPENDED');
CREATE UNIQUE INDEX "driver_operator_associations_driver_operator_pending_key"
  ON "driver_operator_associations"("driverProfileId", "tvdeOperatorId") WHERE "status" = 'PENDING';
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_active_needs_consent_chk"
  CHECK ("status" <> 'ACTIVE' OR ("driverConsentAt" IS NOT NULL AND "operatorApprovedAt" IS NOT NULL));

-- Assignment conflict prevention: one ACTIVE vehicle per driver, one ACTIVE driver per vehicle.
CREATE UNIQUE INDEX "driver_vehicle_assignments_driverProfileId_active_key"
  ON "driver_vehicle_assignments"("driverProfileId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "driver_vehicle_assignments_vehicleId_active_key"
  ON "driver_vehicle_assignments"("vehicleId") WHERE "status" = 'ACTIVE';
