-- Batch 2 P0: driving licence capture, Fleet Manager membership lifecycle, Driver invitations.

-- ── Driving licence ───────────────────────────────────────────────────────────
CREATE TYPE "DrivingLicenceCategory" AS ENUM
  ('AM', 'A1', 'A2', 'A', 'B1', 'B', 'BE', 'C1', 'C1E', 'C', 'CE', 'D1', 'D1E', 'D', 'DE');

ALTER TABLE "driver_profiles"
  ADD COLUMN "licenseCategory" "DrivingLicenceCategory",
  ADD COLUMN "licenseIssueDate" DATE;

-- Backfill from evidence only: the number and issue date on a current, VERIFIED driving licence.
-- Nothing is invented, so a Driver without such a document (a pre-account invited Driver among
-- them) keeps NULL and supplies the details through registration. A number that two Drivers'
-- documents share, or that another profile already holds, is left for a human.
WITH evidence AS (
  SELECT "driverProfileId" AS id, upper(btrim("documentNumber")) AS number
    FROM "driver_document_records"
   WHERE "type" = 'DRIVING_LICENCE' AND "isCurrent" AND "status" = 'VERIFIED'
     AND "documentNumber" IS NOT NULL
), usable AS (
  SELECT e.id, e.number
    FROM evidence e
   WHERE e.number ~ '^[A-Z0-9][A-Z0-9 ./-]{3,31}$'
     AND (SELECT count(*) FROM evidence o WHERE o.number = e.number) = 1
)
UPDATE "driver_profiles" d
   SET "licenseNumber" = u.number
  FROM usable u
 WHERE d."id" = u.id AND d."licenseNumber" IS NULL AND d."anonymizedAt" IS NULL
   AND NOT EXISTS (SELECT 1 FROM "driver_profiles" x WHERE upper(x."licenseNumber") = u.number);

UPDATE "driver_profiles" d
   SET "licenseIssueDate" = r."issuedAt"::date
  FROM "driver_document_records" r
 WHERE r."driverProfileId" = d."id" AND r."type" = 'DRIVING_LICENCE' AND r."isCurrent"
   AND r."status" = 'VERIFIED' AND r."issuedAt" IS NOT NULL AND r."issuedAt" <= now()
   AND d."licenseIssueDate" IS NULL AND d."anonymizedAt" IS NULL;

-- ── Fleet Manager memberships ─────────────────────────────────────────────────
-- The renamed value keeps its identity, so existing rows and the column default follow it.
ALTER TYPE "OperatorMemberStatus" RENAME VALUE 'PENDING' TO 'INVITED';
ALTER TYPE "OperatorMemberStatus" ADD VALUE 'PENDING_VERIFICATION' AFTER 'INVITED';
ALTER TYPE "OperatorMemberStatus" ADD VALUE 'DEACTIVATED' AFTER 'SUSPENDED';

ALTER TABLE "operator_members"
  ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "invitedEmail" VARCHAR(320),
  ADD COLUMN "invitationTokenHash" TEXT,
  ADD COLUMN "invitationExpiresAt" TIMESTAMP(3),
  ADD COLUMN "suspendedByAdmin" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "deactivatedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "operator_members_invitationTokenHash_key"
  ON "operator_members"("invitationTokenHash");

-- One open membership or invitation per address and Operator (Prisma cannot express it).
CREATE UNIQUE INDEX "operator_members_operator_invitedEmail_live_key"
  ON "operator_members"("tvdeOperatorId", lower("invitedEmail"))
  WHERE "status" <> 'REMOVED';

-- Only an invitation that was never accepted may lack an account.
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_account_chk"
  CHECK ("userId" IS NOT NULL OR "status" IN ('INVITED', 'REMOVED'));

ALTER TYPE "OperatorAuditAction" ADD VALUE 'MEMBER_INVITED';
ALTER TYPE "OperatorAuditAction" ADD VALUE 'MEMBER_INVITATION_RESENT';
ALTER TYPE "OperatorAuditAction" ADD VALUE 'MEMBER_STATUS_CHANGED';
ALTER TYPE "OperatorAuditAction" ADD VALUE 'DRIVER_INVITED';
ALTER TYPE "OperatorAuditAction" ADD VALUE 'DRIVER_INVITATION_RESENT';
ALTER TYPE "OperatorAuditAction" ADD VALUE 'DRIVER_INVITATION_REVOKED';

-- ── Driver invitations ────────────────────────────────────────────────────────
CREATE UNIQUE INDEX "driver_invitations_operator_contact_pending_key"
  ON "driver_invitations"("tvdeOperatorId", lower("contactValue"))
  WHERE "status" = 'PENDING';
