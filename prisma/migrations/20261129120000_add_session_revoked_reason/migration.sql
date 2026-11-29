-- CreateEnum
CREATE TYPE "SessionRevocationReason" AS ENUM ('ROTATED', 'LOGGED_OUT', 'REVOKED');

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN "revokedReason" "SessionRevocationReason";

-- Why older sessions were revoked was never recorded. Treat them as ROTATED, so that replaying
-- one still revokes all of the user's sessions, exactly as before this change.
UPDATE "sessions" SET "revokedReason" = 'ROTATED' WHERE "isRevoked" = true;
