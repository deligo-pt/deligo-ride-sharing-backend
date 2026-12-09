-- ============================================================================================
-- Part 6 backfill and invariants.
--
-- This runs as a separate migration because PostgreSQL will not let a transaction use an enum
-- value that was added in the same transaction. The previous migration added the new statuses
-- and columns; by the time this one starts, those values are committed.
--
-- Kept data: every existing row is preserved. Legacy PENDING rows are mapped to the Part 6
-- workflow status that reflects who initiated them. No association, driver, profile or history
-- row is deleted.
-- ============================================================================================

-- Operator-initiated pending requests were waiting for the driver;
-- Driver-initiated requests were waiting for the Operator.
UPDATE "driver_operator_associations"
SET
  "status" = CASE
    WHEN "initiatedBy" = 'OPERATOR' THEN 'PENDING_ACCEPTANCE'::"DriverOperatorAssociationStatus"
    ELSE 'PENDING_REVIEW'::"DriverOperatorAssociationStatus"
  END,
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'PENDING';

-- A driver has at most one LIVE association. TERMINATION_REQUESTED is still live: it remains
-- operationally valid and must block a second association until it is terminated.
DROP INDEX IF EXISTS "driver_operator_associations_driverProfileId_live_key";
CREATE UNIQUE INDEX "driver_operator_associations_driverProfileId_live_key"
  ON "driver_operator_associations"("driverProfileId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED');

-- A driver has at most one OPEN request per Operator. Each pre-active state is open; two
-- simultaneous invitations from the same Operator are never useful.
DROP INDEX IF EXISTS "driver_operator_associations_driver_operator_pending_key";
CREATE UNIQUE INDEX "driver_operator_associations_driver_operator_pending_key"
  ON "driver_operator_associations"("driverProfileId", "tvdeOperatorId")
  WHERE "status" IN ('INVITED', 'PENDING_ACCEPTANCE', 'PENDING_REVIEW');

-- A termination request must always say when it was made and by which party; this is what makes
-- the request auditable even if a later bug forgets to write a history row.
ALTER TABLE "driver_operator_associations"
  ADD CONSTRAINT "driver_operator_associations_termination_request_chk"
  CHECK (
    "status" <> 'TERMINATION_REQUESTED'
    OR ("terminationRequestedAt" IS NOT NULL AND "terminationRequestedByParty" IS NOT NULL)
  );

-- An ACTIVE association always has a contract status; a SIGNED contract always has a signing
-- time. Both are recorded so activation and audit cannot claim a contract that is not there.
ALTER TABLE "driver_operator_associations"
  ADD CONSTRAINT "driver_operator_associations_signed_contract_chk"
  CHECK (
    "contractStatus" <> 'SIGNED'
    OR ("contractSignedAt" IS NOT NULL AND "contractReference" IS NOT NULL)
  );
