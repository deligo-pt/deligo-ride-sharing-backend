-- Custom (vanity) referral codes, and the history of admin changes to the referral program.

-- 1. A vanity code next to the generated one. Unique among vanity codes; it cannot collide with a
--    generated code because of the format CHECK below (generated codes start with "DL").
ALTER TABLE "users" ADD COLUMN "customReferralCode" TEXT;
CREATE UNIQUE INDEX "users_customReferralCode_key" ON "users"("customReferralCode");

-- Prisma does not model CHECK constraints, so they exist only here. 4 to 20 characters of A-Z, 0-9
-- and hyphen, starting and ending with a letter or digit; never the generated "DL" space, and never
-- the development "DEV-" space. (The application also keeps a longer list of reserved prefixes.)
ALTER TABLE "users"
  ADD CONSTRAINT "users_custom_referral_code_format"
  CHECK (
    "customReferralCode" IS NULL
    OR (
      "customReferralCode" ~ '^[A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9]$'
      AND "customReferralCode" !~ '^DL'
      AND "customReferralCode" NOT LIKE 'DEV-%'
    )
  );

-- 2. Admin changes to the program. Append-only; ids of the things changed carry no foreign key, so
--    the history outlives the rows it describes.
CREATE TYPE "ReferralAdminAction" AS ENUM
  ('CONFIG_UPDATED', 'REFERRAL_VOIDED', 'CUSTOM_CODE_SET', 'CUSTOM_CODE_CLEARED');

CREATE TABLE "referral_admin_events" (
    "id" TEXT NOT NULL,
    "action" "ReferralAdminAction" NOT NULL,
    "actorId" TEXT,
    "referralId" TEXT,
    "targetUserId" TEXT,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_admin_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "referral_admin_events_referralId_idx" ON "referral_admin_events"("referralId");
CREATE INDEX "referral_admin_events_targetUserId_idx" ON "referral_admin_events"("targetUserId");
CREATE INDEX "referral_admin_events_action_createdAt_idx" ON "referral_admin_events"("action", "createdAt");

ALTER TABLE "referral_admin_events" ADD CONSTRAINT "referral_admin_events_actorId_fkey"
  FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
