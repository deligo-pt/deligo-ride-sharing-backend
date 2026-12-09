-- Driver Registration, Phase 2: additive schema only. New enums, three new tables, four new
-- NULLABLE columns on "driver_profiles", and their keys and indexes. No existing table, column,
-- enum value or row is altered, dropped, renamed or backfilled; "driver_documents", the legacy
-- KYC columns and "licenseExpiresAt" are untouched.
--
-- Delete behaviour: the address is owned data (CASCADE with the profile, like "driver_documents").
-- Registrations and invitations are history: every foreign key is RESTRICT, so removing a user,
-- driver profile, operator or invitation can never silently delete them.
--
-- "nif" is UNIQUE; Postgres allows any number of NULLs, so drivers without one do not collide.
-- "driver_invitations"."tokenHash" holds a hash only; no raw token is ever stored.
-- "driver_registrations"."invitationId" is UNIQUE: one invitation, at most one registration.
-- "driver_invitations"."acceptedUserId" is a single column: one invitation, at most one acceptor.
--
-- The two CHECK constraints at the end are hand-written (Prisma cannot express them, and
-- "prisma migrate" ignores them when it compares the schema).

-- CreateEnum
CREATE TYPE "DriverRegistrationMethod" AS ENUM ('SELF', 'OPERATOR_INVITED');

-- CreateEnum
CREATE TYPE "DriverRegistrationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DriverInvitationContactType" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "DriverInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED');

-- AlterTable
ALTER TABLE "driver_profiles" ADD COLUMN     "dateOfBirth" DATE,
ADD COLUMN     "imtDriverRegistrationNumber" VARCHAR(50),
ADD COLUMN     "nationality" VARCHAR(2),
ADD COLUMN     "nif" VARCHAR(20);

-- CreateTable
CREATE TABLE "driver_addresses" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "streetName" VARCHAR(255) NOT NULL,
    "buildingNumber" VARCHAR(32) NOT NULL,
    "addressLine2" VARCHAR(255),
    "postalCode" VARCHAR(16) NOT NULL,
    "city" VARCHAR(120) NOT NULL,
    "municipality" VARCHAR(120),
    "district" VARCHAR(120),
    "countryCode" VARCHAR(2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_registrations" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "method" "DriverRegistrationMethod" NOT NULL,
    "status" "DriverRegistrationStatus" NOT NULL DEFAULT 'DRAFT',
    "initiatedByUserId" TEXT NOT NULL,
    "invitationId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_invitations" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "contactType" "DriverInvitationContactType" NOT NULL DEFAULT 'EMAIL',
    "contactValue" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "DriverInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedUserId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_addresses_driverProfileId_key" ON "driver_addresses"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_registrations_driverProfileId_key" ON "driver_registrations"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_registrations_invitationId_key" ON "driver_registrations"("invitationId");

-- CreateIndex
CREATE INDEX "driver_registrations_status_idx" ON "driver_registrations"("status");

-- CreateIndex
CREATE INDEX "driver_registrations_initiatedByUserId_idx" ON "driver_registrations"("initiatedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_invitations_tokenHash_key" ON "driver_invitations"("tokenHash");

-- CreateIndex
CREATE INDEX "driver_invitations_tvdeOperatorId_status_idx" ON "driver_invitations"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "driver_invitations_status_expiresAt_idx" ON "driver_invitations"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "driver_invitations_contactValue_status_idx" ON "driver_invitations"("contactValue", "status");

-- CreateIndex
CREATE INDEX "driver_invitations_invitedById_idx" ON "driver_invitations"("invitedById");

-- CreateIndex
CREATE INDEX "driver_invitations_acceptedUserId_idx" ON "driver_invitations"("acceptedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_profiles_nif_key" ON "driver_profiles"("nif");

-- AddForeignKey
ALTER TABLE "driver_addresses" ADD CONSTRAINT "driver_addresses_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_initiatedByUserId_fkey" FOREIGN KEY ("initiatedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "driver_invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_acceptedUserId_fkey" FOREIGN KEY ("acceptedUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK: an invitation can only be linked to an operator-invited registration.
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_invitation_requires_method_check" CHECK ("invitationId" IS NULL OR "method" = 'OPERATOR_INVITED');

-- CHECK: an invitation is ACCEPTED exactly when both the accepting user and the time are recorded.
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_accepted_consistency_check" CHECK (("status" = 'ACCEPTED') = ("acceptedUserId" IS NOT NULL AND "acceptedAt" IS NOT NULL) AND ("acceptedUserId" IS NULL) = ("acceptedAt" IS NULL));
