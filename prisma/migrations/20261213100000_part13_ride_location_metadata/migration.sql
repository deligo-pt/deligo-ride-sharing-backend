-- Part 13: persist the optional place reference and additional location metadata a client sends.
-- Additive only; existing rides keep NULL for all four columns.
ALTER TABLE "rides"
ADD COLUMN "pickupPlaceReference" TEXT,
ADD COLUMN "pickupMetadata" JSONB,
ADD COLUMN "dropoffPlaceReference" TEXT,
ADD COLUMN "dropoffMetadata" JSONB;
