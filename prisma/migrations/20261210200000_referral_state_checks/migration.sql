-- The referral lifecycle, enforced by the database as well as by the code that moves it:
--
--   PENDING -> QUALIFIED -> REWARDED
--   PENDING -> EXPIRED
--   PENDING | QUALIFIED -> VOIDED
--   LEGACY_NO_REWARD (backfill only, never changes)
--
-- A row that says it qualified or was paid must carry what that needs (when, and the reward amounts
-- in force at the time), and a voided row must say why. Prisma does not model CHECK constraints, so
-- they exist only here. Existing rows are PENDING or LEGACY_NO_REWARD, which none of these touch.
ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_qualified_has_details"
    CHECK (
      "status" NOT IN ('QUALIFIED', 'REWARDED')
      OR ("qualifiedAt" IS NOT NULL
          AND "referrerRewardAmount" IS NOT NULL
          AND "refereeRewardAmount" IS NOT NULL
          AND "rewardCurrency" IS NOT NULL)
    ),
  ADD CONSTRAINT "referrals_rewarded_has_time"
    CHECK (("status" = 'REWARDED') = ("rewardedAt" IS NOT NULL)),
  ADD CONSTRAINT "referrals_voided_has_reason"
    CHECK ("status" <> 'VOIDED' OR "voidReason" IS NOT NULL),
  ADD CONSTRAINT "referrals_reward_amounts_non_negative"
    CHECK (
      COALESCE("referrerRewardAmount", 0) >= 0 AND COALESCE("refereeRewardAmount", 0) >= 0
    );

-- One ride has two sides, so it can qualify one referral per side (its customer's and its driver's),
-- not just one: replace the unique on the ride alone with a unique on (ride, side). Rows with no
-- qualifying ride (NULL) never collide.
DROP INDEX "referrals_qualifyingRideId_key";
CREATE UNIQUE INDEX "referrals_qualifyingRideId_refereeRole_key"
  ON "referrals"("qualifyingRideId", "refereeRole");
