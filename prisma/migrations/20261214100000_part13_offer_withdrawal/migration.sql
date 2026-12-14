-- Part 13 cancellation hardening: offers become an explicit lifecycle instead of implicit rows.
-- Existing offers are still live, so they keep the ACTIVE default.

CREATE TYPE "RideOfferStatus" AS ENUM ('ACTIVE', 'ACCEPTED', 'WITHDRAWN');

ALTER TABLE "ride_offers"
  ADD COLUMN "status" "RideOfferStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "withdrawnAt" TIMESTAMP(3);

CREATE INDEX "ride_offers_rideId_status_idx" ON "ride_offers"("rideId", "status");
