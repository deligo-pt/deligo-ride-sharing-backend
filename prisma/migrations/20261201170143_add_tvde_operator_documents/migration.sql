/*
  Warnings:

  - The values [SUPPORT,REGIONAL] on the enum `AccessLabel` will be removed. If these variants are still used in the database, this will fail.
  - You are about to drop the column `vehicleInsuranceExpiresAt` on the `driver_documents` table. All the data in the column will be lost.
  - You are about to drop the column `vehicleInsuranceUrl` on the `driver_documents` table. All the data in the column will be lost.
  - You are about to drop the column `vehicleRegistrationExpiresAt` on the `driver_documents` table. All the data in the column will be lost.
  - You are about to drop the column `vehicleRegistrationUrl` on the `driver_documents` table. All the data in the column will be lost.
  - You are about to drop the column `licenseExpiresAt` on the `driver_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `licenseNumber` on the `driver_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `accountHolderName` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `activityDocumentExpiresAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `activityDocumentUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `addressProofExpiresAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `addressProofUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `adminNote` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `businessEmail` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `businessLicenseExpiresAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `businessLicenseUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `businessName` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `businessPhone` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `city` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `country` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `district` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `iban` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `ibanProofExpiresAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `ibanProofUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `idProofBackUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `idProofExpiresAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `idProofFrontUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `latitude` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `legalBusinessName` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `licenseNumber` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `longitude` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `nifNumber` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `photoUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `postalCode` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `privacyAcceptedAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `rejectionReason` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `representativeId` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `representativeName` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `reviewedAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `reviewedById` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `signatureUrl` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `signerType` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `state` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `street` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `submittedAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `termsAcceptedAt` on the `fleet_manager_profiles` table. All the data in the column will be lost.
  - The `verificationStatus` column on the `fleet_manager_profiles` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `previousVerificationStatus` column on the `fleet_manager_profiles` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - A unique constraint covering the columns `[tvdeOperatorId]` on the table `fleet_manager_profiles` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[tvdeOperatorId]` on the table `vehicles` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `tvdeOperatorId` to the `fleet_manager_profiles` table without a default value. This is not possible if the table is not empty.
  - Added the required column `tvdeOperatorId` to the `vehicles` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING_VERIFICATION', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "ManagerSignerType" AS ENUM ('ADMIN', 'TVDE_OPERATOR', 'AUTHORIZED_REPRESENTATIVE');

-- CreateEnum
CREATE TYPE "OperatorStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "OperatorDocumentType" AS ENUM ('COMPANY_REGISTRATION_CERTIFICATE', 'NIF_CERTIFICATE', 'IMT_LICENCE_CERTIFICATE', 'PROOF_OF_REGISTERED_ADDRESS', 'REPRESENTATIVE_AUTHORITY', 'OPERATOR_LIABILITY_INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentVerificationStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'EXPIRED', 'SUPERSEDED');

-- AlterEnum
BEGIN;
CREATE TYPE "AccessLabel_new" AS ENUM ('SUPER_ADMIN', 'ADMIN');
ALTER TABLE "public"."admin_profiles" ALTER COLUMN "accessLabel" DROP DEFAULT;
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" TYPE "AccessLabel_new" USING ("accessLabel"::text::"AccessLabel_new");
ALTER TYPE "AccessLabel" RENAME TO "AccessLabel_old";
ALTER TYPE "AccessLabel_new" RENAME TO "AccessLabel";
DROP TYPE "public"."AccessLabel_old";
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" SET DEFAULT 'ADMIN';
COMMIT;

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'TVDE_OPERATOR';

-- DropForeignKey
ALTER TABLE "driver_profiles" DROP CONSTRAINT "driver_profiles_userId_fkey";

-- DropIndex
DROP INDEX "driver_documents_driverProfileId_key";

-- DropIndex
DROP INDEX "driver_profiles_licenseNumber_key";

-- DropIndex
DROP INDEX "fleet_manager_profiles_licenseNumber_key";

-- DropIndex
DROP INDEX "fleet_manager_profiles_nifNumber_key";

-- AlterTable
ALTER TABLE "admin_profiles" ALTER COLUMN "accessLabel" SET DEFAULT 'ADMIN';

-- AlterTable
ALTER TABLE "driver_documents" DROP COLUMN "vehicleInsuranceExpiresAt",
DROP COLUMN "vehicleInsuranceUrl",
DROP COLUMN "vehicleRegistrationExpiresAt",
DROP COLUMN "vehicleRegistrationUrl",
ALTER COLUMN "driverProfileId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "driver_profiles" DROP COLUMN "licenseExpiresAt",
DROP COLUMN "licenseNumber";

-- AlterTable
ALTER TABLE "fleet_manager_profiles" DROP COLUMN "accountHolderName",
DROP COLUMN "activityDocumentExpiresAt",
DROP COLUMN "activityDocumentUrl",
DROP COLUMN "addressProofExpiresAt",
DROP COLUMN "addressProofUrl",
DROP COLUMN "adminNote",
DROP COLUMN "businessEmail",
DROP COLUMN "businessLicenseExpiresAt",
DROP COLUMN "businessLicenseUrl",
DROP COLUMN "businessName",
DROP COLUMN "businessPhone",
DROP COLUMN "city",
DROP COLUMN "country",
DROP COLUMN "district",
DROP COLUMN "iban",
DROP COLUMN "ibanProofExpiresAt",
DROP COLUMN "ibanProofUrl",
DROP COLUMN "idProofBackUrl",
DROP COLUMN "idProofExpiresAt",
DROP COLUMN "idProofFrontUrl",
DROP COLUMN "latitude",
DROP COLUMN "legalBusinessName",
DROP COLUMN "licenseNumber",
DROP COLUMN "longitude",
DROP COLUMN "nifNumber",
DROP COLUMN "photoUrl",
DROP COLUMN "postalCode",
DROP COLUMN "privacyAcceptedAt",
DROP COLUMN "rejectionReason",
DROP COLUMN "representativeId",
DROP COLUMN "representativeName",
DROP COLUMN "reviewedAt",
DROP COLUMN "reviewedById",
DROP COLUMN "signatureUrl",
DROP COLUMN "signerType",
DROP COLUMN "state",
DROP COLUMN "street",
DROP COLUMN "submittedAt",
DROP COLUMN "termsAcceptedAt",
ADD COLUMN     "tvdeOperatorId" TEXT NOT NULL,
DROP COLUMN "verificationStatus",
ADD COLUMN     "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
DROP COLUMN "previousVerificationStatus",
ADD COLUMN     "previousVerificationStatus" "VerificationStatus";

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "tvdeOperatorId" TEXT NOT NULL,
ALTER COLUMN "driverProfileId" DROP NOT NULL;

-- DropEnum
DROP TYPE "FleetSignerType";

-- DropEnum
DROP TYPE "FleetVerificationStatus";

-- CreateTable
CREATE TABLE "tvde_operators" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "totalVehicales" INTEGER NOT NULL DEFAULT 0,
    "legalCompanyName" TEXT NOT NULL,
    "companyRegistrationNum" TEXT NOT NULL,
    "nif" TEXT NOT NULL,
    "registeredAddress" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "imtLicenceNumber" TEXT NOT NULL,
    "licenceIssuedAt" TIMESTAMP(3),
    "licenceExpiresAt" TIMESTAMP(3),
    "representativeName" TEXT NOT NULL,
    "representativeEmail" TEXT NOT NULL,
    "representativePhone" TEXT,
    "representativeRole" TEXT,
    "status" "OperatorStatus" NOT NULL DEFAULT 'DRAFT',
    "rejectionReason" TEXT,
    "suspensionReason" TEXT,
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
    "companyRegistrationCertificateUrl" TEXT,
    "nifCertificateUrl" TEXT,
    "imtLicenceCertificateUrl" TEXT,
    "proofOfRegisteredAddressUrl" TEXT,
    "representativeAuthorityUrl" TEXT,
    "operatorLiabilityInsuranceUrl" TEXT,
    "otherDocumentUrl" TEXT,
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
CREATE INDEX "tvde_operator_documents_operatorId_isCurrent_idx" ON "tvde_operator_documents"("operatorId", "isCurrent");

-- CreateIndex
CREATE INDEX "tvde_operator_documents_status_expiresAt_idx" ON "tvde_operator_documents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operator_documents_operatorId_version_key" ON "tvde_operator_documents"("operatorId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_manager_profiles_tvdeOperatorId_key" ON "fleet_manager_profiles"("tvdeOperatorId");

-- CreateIndex
CREATE INDEX "fleet_manager_profiles_verificationStatus_idx" ON "fleet_manager_profiles"("verificationStatus");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_tvdeOperatorId_key" ON "vehicles"("tvdeOperatorId");

-- AddForeignKey
ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fleet_manager_profiles" ADD CONSTRAINT "fleet_manager_profiles_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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
