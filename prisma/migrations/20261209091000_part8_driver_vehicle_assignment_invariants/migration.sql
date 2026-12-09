-- Part 8 — Driver-Vehicle Assignment: invariants and backfill.
--
-- Runs as a separate migration because it uses the SUSPENDED and REPLACED enum values added by
-- the previous migration. PostgreSQL only makes a new enum value usable after that transaction
-- commits (the same reason Part 6 split its enum addition from its partial indexes).

-- Backfill the Operator of existing assignments from their Vehicle. Legacy assignments whose
-- Vehicle has no Operator stay NULL and remain non-dispatchable; no row is deleted or re-pointed.
UPDATE "driver_vehicle_assignments" AS a
SET "tvdeOperatorId" = v."tvdeOperatorId"
FROM "vehicles" AS v
WHERE v."id" = a."vehicleId"
  AND a."tvdeOperatorId" IS NULL
  AND v."tvdeOperatorId" IS NOT NULL;

-- Conflict rule. A Driver has at most one live assignment and a Vehicle has at most one live
-- assignment. SUSPENDED is live: the pair is reserved until the assignment is reinstated or
-- terminated, so a suspended Driver cannot silently acquire a second Vehicle (or vice versa).
-- Only ACTIVE assignments make a Driver dispatch-eligible.
DROP INDEX IF EXISTS "driver_vehicle_assignments_driverProfileId_active_key";
DROP INDEX IF EXISTS "driver_vehicle_assignments_vehicleId_active_key";

CREATE UNIQUE INDEX "driver_vehicle_assignments_driverProfileId_live_key"
  ON "driver_vehicle_assignments"("driverProfileId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED');

CREATE UNIQUE INDEX "driver_vehicle_assignments_vehicleId_live_key"
  ON "driver_vehicle_assignments"("vehicleId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED');

-- A suspension is always attributable to a time and a reason. The actor FK is SET NULL on user
-- deletion, so it is not part of the check; the API requires it on write.
ALTER TABLE "driver_vehicle_assignments"
  ADD CONSTRAINT "driver_vehicle_assignments_suspension_chk"
  CHECK (
    "status" <> 'SUSPENDED'
    OR ("suspendedAt" IS NOT NULL AND "suspensionReason" IS NOT NULL)
  );

-- A closed assignment always says when and why it closed. TERMINATED = ended without a successor;
-- REPLACED = ended because a newer assignment took over (the chain is linked by previousAssignmentId).
ALTER TABLE "driver_vehicle_assignments"
  ADD CONSTRAINT "driver_vehicle_assignments_closure_chk"
  CHECK (
    "status" NOT IN ('TERMINATED', 'REPLACED')
    OR ("terminatedAt" IS NOT NULL AND "terminationReason" IS NOT NULL)
  );

-- An assignment can never be its own predecessor.
ALTER TABLE "driver_vehicle_assignments"
  ADD CONSTRAINT "driver_vehicle_assignments_replacement_chain_chk"
  CHECK ("previousAssignmentId" IS NULL OR "previousAssignmentId" <> "id");
