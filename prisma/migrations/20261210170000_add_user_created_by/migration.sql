-- Separate "who created this admin" from "whose referral code did this person sign up with".
-- Admin invitations used to be stored in "referrerId", which made every admin look like a referral
-- of the admin who invited them (and would have counted them in any referral statistic or reward).

-- AlterTable
ALTER TABLE "users" ADD COLUMN "createdById" TEXT;

-- CreateIndex
CREATE INDEX "users_createdById_idx" ON "users"("createdById");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: admin accounts are only ever created by another admin (POST /auth/admin/create), never
-- through a referral code, so a "referrerId" on one of them is the creator. Both right-hand sides
-- read the row as it was before the update, so this is a move, not a copy.
UPDATE "users"
SET "createdById" = "referrerId",
    "referrerId" = NULL
WHERE "role" IN ('ADMIN', 'SUPER_ADMIN')
  AND "referrerId" IS NOT NULL;
