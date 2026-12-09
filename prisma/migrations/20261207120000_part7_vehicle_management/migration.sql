-- Part 7 — Vehicle Management
-- Adds the full vehicle lifecycle, document versions and an append-only vehicle history.

-- CreateEnum
CREATE TYPE "VehicleDocumentCategory" AS ENUM ('VEHICLE_REGISTRATION_CERTIFICATE', 'INSURANCE_CERTIFICATE', 'PERIODIC_INSPECTION_CERTIFICATE', 'TVDE_REGISTRATION_EVIDENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "VehicleInspectionType" AS ENUM ('PERIODIC', 'EXTRAORDINARY', 'INITIAL', 'OTHER');

-- CreateEnum
CREATE TYPE "VehicleHistoryAction" AS ENUM ('CREATED', 'UPDATED', 'SUBMITTED', 'RESUBMITTED', 'DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED', 'APPROVED', 'REJECTED', 'SUSPENDED', 'REINSTATED', 'DEACTIVATED', 'REACTIVATED', 'EXPIRED');

-- AlterEnum
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_VIEW';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_CREATE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_UPDATE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_DOCUMENT_MANAGE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_SUSPEND';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'VEHICLE_DEACTIVATE';

-- AlterEnum
ALTER TYPE "VehicleApprovalStatus" ADD VALUE 'DRAFT';
ALTER TYPE "VehicleApprovalStatus" ADD VALUE 'EXPIRED';
ALTER TYPE "VehicleApprovalStatus" ADD VALUE 'DEACTIVATED';

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "deactivatedAt" TIMESTAMP(3),
ADD COLUMN     "deactivationReason" TEXT,
ADD COLUMN     "expiredAt" TIMESTAMP(3),
ADD COLUMN     "imtRegistrationDate" TIMESTAMP(3),
ADD COLUMN     "imtRegistrationNumber" TEXT,
ADD COLUMN     "inspectionDate" TIMESTAMP(3),
ADD COLUMN     "inspectionDocumentUrl" TEXT,
ADD COLUMN     "inspectionExpiryDate" TIMESTAMP(3),
ADD COLUMN     "inspectionType" "VehicleInspectionType",
ADD COLUMN     "insurancePolicyNumber" TEXT,
ADD COLUMN     "insuranceProvider" TEXT,
ADD COLUMN     "insuranceStartDate" TIMESTAMP(3),
ADD COLUMN     "previousStatus" "VehicleApprovalStatus",
ADD COLUMN     "registrationAuthority" TEXT,
ADD COLUMN     "registrationDate" TIMESTAMP(3),
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionReason" TEXT,
ADD COLUMN     "tvdeRegistrationDate" TIMESTAMP(3),
ADD COLUMN     "tvdeRegistrationEvidenceUrl" TEXT,
ADD COLUMN     "tvdeRegistrationExpiryDate" TIMESTAMP(3),
ADD COLUMN     "tvdeRegistrationNumber" TEXT,
ADD COLUMN     "vin" TEXT;

-- CreateTable
CREATE TABLE "vehicle_documents" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "category" "VehicleDocumentCategory" NOT NULL,
    "label" TEXT,
    "documentNumber" TEXT,
    "fileUrl" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "uploadedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_history" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "documentId" TEXT,
    "action" "VehicleHistoryAction" NOT NULL,
    "fromStatus" "VehicleApprovalStatus",
    "toStatus" "VehicleApprovalStatus",
    "fromDocumentStatus" "DocumentVerificationStatus",
    "toDocumentStatus" "DocumentVerificationStatus",
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_documents_vehicleId_category_isCurrent_idx" ON "vehicle_documents"("vehicleId", "category", "isCurrent");

-- CreateIndex
CREATE INDEX "vehicle_documents_status_expiresAt_idx" ON "vehicle_documents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_documents_vehicleId_category_version_key" ON "vehicle_documents"("vehicleId", "category", "version");

-- Part 7: at most one current version per vehicle/category. Prisma cannot express this partial
-- unique index, so it is maintained here.
CREATE UNIQUE INDEX "vehicle_documents_vehicleId_category_current_key"
ON "vehicle_documents"("vehicleId", "category")
WHERE "isCurrent" = true;

-- CreateIndex
CREATE INDEX "vehicle_history_vehicleId_createdAt_idx" ON "vehicle_history"("vehicleId", "createdAt");

-- CreateIndex
CREATE INDEX "vehicle_history_documentId_createdAt_idx" ON "vehicle_history"("documentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_vin_key" ON "vehicles"("vin");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_insuranceExpiryDate_idx" ON "vehicles"("approvalStatus", "insuranceExpiryDate");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_inspectionExpiryDate_idx" ON "vehicles"("approvalStatus", "inspectionExpiryDate");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_registrationExpiryDate_idx" ON "vehicles"("approvalStatus", "registrationExpiryDate");

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "vehicle_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddCheckConstraint
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_version_positive_chk" CHECK ("version" > 0);

-- AddCheckConstraint
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_expiry_after_issue_chk"
CHECK ("expiresAt" IS NULL OR "issuedAt" IS NULL OR "expiresAt" > "issuedAt");

-- AddCheckConstraint
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_document_action_chk"
CHECK (
  "documentId" IS NULL
  OR "action" IN ('DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED')
);
