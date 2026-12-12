-- Parts 6-10 audit hardening. Additive only: no existing row is deleted or reclassified.
-- New enum values are not used by any statement below (PostgreSQL forbids that in one transaction).

-- CreateEnum
CREATE TYPE "OperatorLicenceRenewalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "OperatorAuditAction" AS ENUM ('LICENCE_RENEWAL_SUBMITTED', 'LICENCE_RENEWAL_APPROVED', 'LICENCE_RENEWAL_REJECTED', 'LICENCE_EXPIRY_SET_BY_ADMIN', 'MEMBER_PERMISSIONS_CHANGED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DriverDocumentType" ADD VALUE 'GROUP_2';
ALTER TYPE "DriverDocumentType" ADD VALUE 'CMTVDE';

-- AlterEnum
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE 'COMPLIANCE_VERIFIED';

-- AlterEnum
ALTER TYPE "EligibilityTrigger" ADD VALUE 'EXPIRY_SWEEP';

-- CreateTable
CREATE TABLE "ride_offers" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ride_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_licence_renewals" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "licenceIssuedAt" TIMESTAMP(3),
    "licenceExpiresAt" TIMESTAMP(3) NOT NULL,
    "documentUrl" TEXT,
    "status" "OperatorLicenceRenewalStatus" NOT NULL DEFAULT 'PENDING',
    "submittedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_licence_renewals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_audit_logs" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "action" "OperatorAuditAction" NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ride_offers_driverProfileId_idx" ON "ride_offers"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "ride_offers_rideId_driverProfileId_key" ON "ride_offers"("rideId", "driverProfileId");

-- CreateIndex
CREATE INDEX "operator_licence_renewals_tvdeOperatorId_submittedAt_idx" ON "operator_licence_renewals"("tvdeOperatorId", "submittedAt");

-- CreateIndex
CREATE INDEX "operator_licence_renewals_status_idx" ON "operator_licence_renewals"("status");

-- CreateIndex
CREATE INDEX "operator_audit_logs_tvdeOperatorId_createdAt_idx" ON "operator_audit_logs"("tvdeOperatorId", "createdAt");

-- AddForeignKey
ALTER TABLE "ride_offers" ADD CONSTRAINT "ride_offers_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_offers" ADD CONSTRAINT "ride_offers_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_licence_renewals" ADD CONSTRAINT "operator_licence_renewals_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_audit_logs" ADD CONSTRAINT "operator_audit_logs_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One open licence renewal request per Operator (Prisma cannot express a partial unique index).
CREATE UNIQUE INDEX "operator_licence_renewals_one_pending_key"
  ON "operator_licence_renewals"("tvdeOperatorId")
  WHERE "status" = 'PENDING';

-- TVDE registration evidence is now mandatory and is read from the versioned document table.
-- Vehicles that only hold it in the legacy URL column get it mirrored into a current document, the
-- same way the Part 7 backfill mirrored registration and insurance. Vehicles with no evidence at
-- all are left as they are: eligibility and assignment refuse them until evidence is uploaded and
-- verified.
WITH legacy AS (
  SELECT
    v."id" AS vehicle_id,
    v."approvalStatus" AS vehicle_status,
    v."tvdeRegistrationEvidenceUrl" AS url,
    v."tvdeRegistrationExpiryDate" AS expires_at,
    v."reviewedAt" AS reviewed_at,
    v."reviewedById" AS reviewed_by_id,
    v."createdAt" AS created_at,
    v."updatedAt" AS updated_at,
    COALESCE(v."createdById", op."userId") AS uploaded_by_id
  FROM "vehicles" v
  LEFT JOIN "tvde_operators" op ON op."id" = v."tvdeOperatorId"
  WHERE v."tvdeRegistrationEvidenceUrl" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "vehicle_documents" d
      WHERE d."vehicleId" = v."id" AND d."category" = 'TVDE_REGISTRATION_EVIDENCE'
    )
    -- Only vehicles already on the document model: a vehicle with no document rows at all keeps
    -- being read through its legacy columns as a whole.
    AND EXISTS (SELECT 1 FROM "vehicle_documents" d WHERE d."vehicleId" = v."id")
)
INSERT INTO "vehicle_documents" (
  "id", "vehicleId", "category", "fileUrl", "expiresAt", "version", "isCurrent", "status",
  "uploadedById", "submittedAt", "reviewedById", "reviewedAt", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  l.vehicle_id,
  'TVDE_REGISTRATION_EVIDENCE'::"VehicleDocumentCategory",
  l.url,
  l.expires_at,
  1,
  true,
  CASE
    WHEN l.vehicle_status IN ('APPROVED', 'SUSPENDED') THEN 'VERIFIED'::"DocumentVerificationStatus"
    WHEN l.vehicle_status = 'REJECTED' THEN 'REJECTED'::"DocumentVerificationStatus"
    ELSE 'SUBMITTED'::"DocumentVerificationStatus"
  END,
  l.uploaded_by_id,
  l.created_at,
  l.reviewed_by_id,
  CASE WHEN l.vehicle_status IN ('APPROVED', 'SUSPENDED', 'REJECTED') THEN l.reviewed_at END,
  l.created_at,
  l.updated_at
FROM legacy l
WHERE l.uploaded_by_id IS NOT NULL;
