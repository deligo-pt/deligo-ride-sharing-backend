-- CreateEnum
CREATE TYPE "AssociationParty" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "AssociationContractType" AS ENUM ('EMPLOYMENT', 'SERVICE_PROVISION', 'PARTNERSHIP', 'OTHER');

-- CreateEnum
CREATE TYPE "AssociationContractStatus" AS ENUM ('NOT_PROVIDED', 'DRAFT', 'PENDING_SIGNATURE', 'SIGNED', 'ACTIVE', 'EXPIRED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AssociationHistoryAction" AS ENUM ('INVITED', 'NOTIFICATION_SENT', 'ACCEPTED', 'REJECTED', 'CONFIRMED', 'CONTRACT_UPDATED', 'SUSPENDED', 'REINSTATED', 'TERMINATION_REQUESTED', 'TERMINATION_CONFIRMED', 'TERMINATION_DECLINED', 'TERMINATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "FleetManagerPermission" AS ENUM ('DRIVER_VIEW', 'DRIVER_INVITE', 'ASSOCIATION_REVIEW', 'ASSOCIATION_SUSPEND', 'ASSOCIATION_REINSTATE', 'ASSOCIATION_TERMINATE', 'ASSOCIATION_TERMINATION_CONFIRM');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DriverOperatorAssociationStatus" ADD VALUE 'INVITED';
ALTER TYPE "DriverOperatorAssociationStatus" ADD VALUE 'PENDING_ACCEPTANCE';
ALTER TYPE "DriverOperatorAssociationStatus" ADD VALUE 'PENDING_REVIEW';
ALTER TYPE "DriverOperatorAssociationStatus" ADD VALUE 'TERMINATION_REQUESTED';

-- AlterTable
ALTER TABLE "driver_operator_associations" ADD COLUMN     "contractDocumentUrl" TEXT,
ADD COLUMN     "contractEndDate" TIMESTAMP(3),
ADD COLUMN     "contractReference" TEXT,
ADD COLUMN     "contractSignedAt" TIMESTAMP(3),
ADD COLUMN     "contractStartDate" TIMESTAMP(3),
ADD COLUMN     "contractStatus" "AssociationContractStatus" NOT NULL DEFAULT 'NOT_PROVIDED',
ADD COLUMN     "contractType" "AssociationContractType",
ADD COLUMN     "contractVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "previousStatus" "DriverOperatorAssociationStatus",
ADD COLUMN     "terminationConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "terminationConfirmedById" TEXT,
ADD COLUMN     "terminationRejectedAt" TIMESTAMP(3),
ADD COLUMN     "terminationRejectionReason" TEXT,
ADD COLUMN     "terminationRequestReason" TEXT,
ADD COLUMN     "terminationRequestedAt" TIMESTAMP(3),
ADD COLUMN     "terminationRequestedById" TEXT,
ADD COLUMN     "terminationRequestedByParty" "AssociationParty",
ALTER COLUMN "status" SET DEFAULT 'PENDING_ACCEPTANCE';

-- AlterTable
ALTER TABLE "operator_members" ADD COLUMN     "permissions" "FleetManagerPermission"[] DEFAULT ARRAY[]::"FleetManagerPermission"[];

-- CreateTable
CREATE TABLE "driver_operator_association_history" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "action" "AssociationHistoryAction" NOT NULL,
    "fromStatus" "DriverOperatorAssociationStatus",
    "toStatus" "DriverOperatorAssociationStatus",
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_association_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_operator_association_history_associationId_createdAt_idx" ON "driver_operator_association_history"("associationId", "createdAt");

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminationRequestedById_fkey" FOREIGN KEY ("terminationRequestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminationConfirmedById_fkey" FOREIGN KEY ("terminationConfirmedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_history" ADD CONSTRAINT "driver_operator_association_history_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_history" ADD CONSTRAINT "driver_operator_association_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
