-- Referral records, the program config, and the link from the wallet ledger to a referral.
--
-- No reward is paid by this migration: the program is created switched off with both reward amounts
-- at 0.00, and every existing attribution is backfilled as LEGACY_NO_REWARD.

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('PENDING', 'QUALIFIED', 'REWARDED', 'EXPIRED', 'VOIDED', 'LEGACY_NO_REWARD');

-- CreateTable
CREATE TABLE "referrals" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "codeUsed" TEXT NOT NULL,
    "refereeRole" "UserRole" NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'PENDING',
    "qualifyingRideId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "qualifiedAt" TIMESTAMP(3),
    "rewardedAt" TIMESTAMP(3),
    "referrerRewardAmount" DECIMAL(12,2),
    "refereeRewardAmount" DECIMAL(12,2),
    "rewardCurrency" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_program_config" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "referrerRewardAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "refereeRewardAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "minQualifyingFare" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "qualificationWindowDays" INTEGER NOT NULL DEFAULT 30,
    "maxRewardsPerReferrer" INTEGER NOT NULL DEFAULT 20,
    "rewardCapWindowDays" INTEGER NOT NULL DEFAULT 30,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referral_program_config_pkey" PRIMARY KEY ("id")
);

-- AlterTable: the ledger can point at the referral it pays for.
ALTER TABLE "wallet_transactions" ADD COLUMN "referralId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "referrals_refereeId_key" ON "referrals"("refereeId");
CREATE UNIQUE INDEX "referrals_qualifyingRideId_key" ON "referrals"("qualifyingRideId");
CREATE INDEX "referrals_referrerId_status_idx" ON "referrals"("referrerId", "status");
CREATE INDEX "referrals_status_expiresAt_idx" ON "referrals"("status", "expiresAt");
CREATE INDEX "wallet_transactions_referralId_idx" ON "wallet_transactions"("referralId");

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrerId_fkey"
  FOREIGN KEY ("referrerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_refereeId_fkey"
  FOREIGN KEY ("refereeId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_qualifyingRideId_fkey"
  FOREIGN KEY ("qualifyingRideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_referralId_fkey"
  FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Prisma does not model CHECK constraints, so they exist only here.
ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_not_self" CHECK ("referrerId" <> "refereeId");
ALTER TABLE "referral_program_config"
  ADD CONSTRAINT "referral_program_config_singleton" CHECK ("id" = 'default'),
  ADD CONSTRAINT "referral_program_config_amounts_non_negative"
    CHECK ("referrerRewardAmount" >= 0 AND "refereeRewardAmount" >= 0 AND "minQualifyingFare" >= 0),
  ADD CONSTRAINT "referral_program_config_periods_positive"
    CHECK ("qualificationWindowDays" > 0 AND "rewardCapWindowDays" > 0 AND "maxRewardsPerReferrer" > 0);
-- A referral reward always says which referral it pays for. Plain CHECK (validated now): it fails
-- the migration, rather than being skipped, if an old row has this type without a referral.
ALTER TABLE "wallet_transactions"
  ADD CONSTRAINT "wallet_transactions_reward_has_referral"
  CHECK ("type" <> 'REFERRAL_REWARD' OR "referralId" IS NOT NULL);

-- The program starts switched off, both rewards at 0.00 (referrer-only is a later setting).
INSERT INTO "referral_program_config" ("id", "updatedAt") VALUES ('default', now());

-- Backfill: everyone already attributed to a referrer is recorded, as history only. Admin accounts
-- are excluded: an admin's `referrerId` was moved to `createdById` by an earlier migration, and an
-- admin was never referred. Re-running is safe (one row per referee).
INSERT INTO "referrals"
  ("id", "referrerId", "refereeId", "codeUsed", "refereeRole", "status", "expiresAt", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u."referrerId", u."id", r."referralCode", u."role", 'LEGACY_NO_REWARD',
       u."createdAt", u."createdAt", now()
FROM "users" AS u
JOIN "users" AS r ON r."id" = u."referrerId"
WHERE u."referrerId" IS NOT NULL
  AND u."referrerId" <> u."id"
  AND u."role" NOT IN ('ADMIN', 'SUPER_ADMIN')
ON CONFLICT ("refereeId") DO NOTHING;
