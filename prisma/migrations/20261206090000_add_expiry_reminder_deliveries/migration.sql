-- Part 11, Step 5.2: persistent ledger of automated expiry-reminder deliveries. Additive only: new
-- enums, one new table and one foreign key to "users"; no existing table, row or column is touched.
--
-- One row = one channel delivery of one reminder milestone to one recipient. The unique index is
-- the idempotency key: (source type, owner, document kind, Lisbon expiry date, milestone,
-- recipient, channel). It deliberately excludes "sourceRowId" (Operator document versions get new
-- ids). "ownerId" and "sourceRowId" are not foreign keys because the source is polymorphic.
-- "milestone" is validated by the application (30, 15, 7, 1, 0), not by a CHECK constraint, so the
-- set can change without a migration. Deleting a user cascades to their reminder rows, as it does
-- for notifications and sessions.

-- CreateEnum
CREATE TYPE "ExpiryReminderSourceType" AS ENUM ('DRIVER_DOCUMENT', 'OPERATOR_DOCUMENT', 'OPERATOR_LICENCE');

-- CreateEnum
CREATE TYPE "ExpiryReminderDocumentKind" AS ENUM ('DRIVING_LICENCE', 'REPRESENTATIVE_ID_FRONT', 'REPRESENTATIVE_ID_BACK', 'PROOF_OF_REGISTERED_ADDRESS', 'COMPANY_REGISTRATION_CERTIFICATE', 'IBAN_PROOF', 'IMT_LICENCE');

-- CreateEnum
CREATE TYPE "ExpiryReminderRecipientReason" AS ENUM ('DRIVER_SELF', 'OPERATOR_OWNER', 'FLEET_MANAGER');

-- CreateEnum
CREATE TYPE "ExpiryReminderChannel" AS ENUM ('PUSH', 'EMAIL');

-- CreateEnum
CREATE TYPE "ExpiryReminderDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'RETRY_WAIT', 'SENT', 'SKIPPED', 'CANCELLED', 'FAILED');

-- CreateTable
CREATE TABLE "expiry_reminder_deliveries" (
    "id" TEXT NOT NULL,
    "sourceType" "ExpiryReminderSourceType" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "documentKind" "ExpiryReminderDocumentKind" NOT NULL,
    "expiryLocalDate" DATE NOT NULL,
    "expiryInstant" TIMESTAMP(3) NOT NULL,
    "sourceRowId" TEXT,
    "milestone" INTEGER NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "recipientReason" "ExpiryReminderRecipientReason" NOT NULL,
    "channel" "ExpiryReminderChannel" NOT NULL,
    "language" "PreferredLanguage" NOT NULL DEFAULT 'EN',
    "status" "ExpiryReminderDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "outcomeCode" TEXT,
    "lastErrorCode" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expiry_reminder_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_status_nextAttemptAt_idx" ON "expiry_reminder_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_leaseUntil_idx" ON "expiry_reminder_deliveries"("leaseUntil");

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_recipientUserId_createdAt_idx" ON "expiry_reminder_deliveries"("recipientUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "expiry_reminder_deliveries_identity_key" ON "expiry_reminder_deliveries"("sourceType", "ownerId", "documentKind", "expiryLocalDate", "milestone", "recipientUserId", "channel");

-- AddForeignKey
ALTER TABLE "expiry_reminder_deliveries" ADD CONSTRAINT "expiry_reminder_deliveries_recipientUserId_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

