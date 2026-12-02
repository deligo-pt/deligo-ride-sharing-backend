-- Sprint 2.1: manual-offline preference and race-free eligibility history. Additive, one transaction.

-- Keeps a driver's own "stay offline" choice across a ride. Defaults to false, so a driver who is
-- on a ride when this is applied is not put back online automatically afterwards (the safe side).
ALTER TABLE "driver_profiles" ADD COLUMN "resumeOnlineAfterRide" BOOLEAN NOT NULL DEFAULT false;

-- History order number per driver, so concurrent writers of the same transition collide.
ALTER TABLE "driver_eligibility_history" ADD COLUMN "seq" INTEGER;

UPDATE "driver_eligibility_history" h
SET "seq" = ranked.n
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "driverProfileId" ORDER BY "createdAt", "id") AS n
  FROM "driver_eligibility_history"
) ranked
WHERE h."id" = ranked."id";

ALTER TABLE "driver_eligibility_history" ALTER COLUMN "seq" SET NOT NULL;

CREATE UNIQUE INDEX "driver_eligibility_history_driverProfileId_seq_key"
  ON "driver_eligibility_history"("driverProfileId", "seq");
