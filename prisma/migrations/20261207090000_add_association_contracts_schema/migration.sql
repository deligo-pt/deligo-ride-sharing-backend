-- Driver-Operator Association, Phase 3 Step 1: additive schema only.
-- Adds: three enums; "operator_members"."permissions" (empty by default, so no existing member
-- is granted anything); two NULLABLE columns on "driver_operator_associations" ("contractId",
-- "invitationId"); three new tables (versioned contracts, per-association contract acceptances,
-- append-only association events) with their keys and indexes.
-- Nothing existing is dropped, renamed, updated, deleted, backfilled or made NOT NULL. Existing
-- associations keep a NULL "contractId" and "invitationId"; the legacy partial unique indexes and
-- the "active_needs_consent" CHECK are untouched.
--
-- Delete behaviour: every foreign key is RESTRICT (history is never cascade-deleted), except
-- "driver_operator_association_events"."actorUserId", which is SET NULL like the actor columns of
-- "driver_operator_associations"; the event keeps "actorRoleSnapshot".
--
-- The CHECK constraints and TRIGGERS below the generated DDL are hand-written. Prisma cannot
-- express them and "prisma migrate" does not detect them in a drift comparison, so removing one
-- by hand would go unnoticed. They are documented again in the final section.

-- CreateEnum
CREATE TYPE "ContractAcceptanceParty" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "AssociationEventType" AS ENUM ('REQUESTED', 'CONTRACT_ASSIGNED', 'DRIVER_CONTRACT_ACCEPTED', 'OPERATOR_CONTRACT_ACCEPTED', 'ACTIVATED', 'SUSPENDED', 'REINSTATED', 'REJECTED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "OperatorMemberPermission" AS ENUM ('DRIVER_INVITE', 'ASSOCIATION_MANAGE', 'CONTRACT_UPLOAD', 'CONTRACT_ACCEPT');

-- AlterTable
ALTER TABLE "driver_operator_associations" ADD COLUMN     "contractId" TEXT,
ADD COLUMN     "invitationId" TEXT;

-- AlterTable
-- Integration note (Mesbah-part-6-and-7): "operator_members"."permissions" is already added by
-- 20261206115518_driver_operator_association_lifecycle as "FleetManagerPermission"[] and extended
-- by 20261207160000_integrate_dev_permissions. Adding it again here would fail, so the duplicate
-- ADD COLUMN is intentionally omitted. The enum, the CHECK constraint and every contract table
-- below are kept exactly as the dev migration had them.

-- CreateTable
CREATE TABLE "driver_operator_contracts" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(127) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "contentSha256" VARCHAR(64) NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_contract_acceptances" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "party" "ContractAcceptanceParty" NOT NULL,
    "acceptedByUserId" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contractVersionSnapshot" INTEGER NOT NULL,
    "contentSha256Snapshot" VARCHAR(64) NOT NULL,

    CONSTRAINT "driver_operator_contract_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_association_events" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "eventType" "AssociationEventType" NOT NULL,
    "fromStatus" "DriverOperatorAssociationStatus",
    "toStatus" "DriverOperatorAssociationStatus",
    "actorUserId" TEXT,
    "actorRoleSnapshot" "UserRole",
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_association_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contracts_storageKey_key" ON "driver_operator_contracts"("storageKey");

-- CreateIndex
CREATE INDEX "driver_operator_contracts_uploadedById_idx" ON "driver_operator_contracts"("uploadedById");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contracts_tvdeOperatorId_version_key" ON "driver_operator_contracts"("tvdeOperatorId", "version");

-- CreateIndex
CREATE INDEX "driver_operator_contract_acceptances_contractId_idx" ON "driver_operator_contract_acceptances"("contractId");

-- CreateIndex
CREATE INDEX "driver_operator_contract_acceptances_acceptedByUserId_idx" ON "driver_operator_contract_acceptances"("acceptedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contract_acceptances_associationId_contract_key" ON "driver_operator_contract_acceptances"("associationId", "contractId", "party");

-- CreateIndex
CREATE INDEX "driver_operator_association_events_associationId_createdAt_idx" ON "driver_operator_association_events"("associationId", "createdAt");

-- CreateIndex
CREATE INDEX "driver_operator_association_events_actorUserId_idx" ON "driver_operator_association_events"("actorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_associations_invitationId_key" ON "driver_operator_associations"("invitationId");

-- CreateIndex
CREATE INDEX "driver_operator_associations_contractId_idx" ON "driver_operator_associations"("contractId");

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "driver_operator_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "driver_invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "driver_operator_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_events" ADD CONSTRAINT "driver_operator_association_events_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_events" ADD CONSTRAINT "driver_operator_association_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Hand-written CHECK constraints
-- ---------------------------------------------------------------------------------------------

-- The column is nullable only because Prisma generates scalar lists that way; never allow NULL.
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_permissions_not_null_chk"
  CHECK ("permissions" IS NOT NULL);

-- Contract content: a version starts at 1, the file is not empty, the hash is a lower-case
-- hex SHA-256, and the storage key is an object key, never a URL (contracts are private).
ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_content_chk"
  CHECK (
    "version" >= 1
    AND "sizeBytes" > 0
    AND "contentSha256" ~ '^[0-9a-f]{64}$'
    AND "storageKey" !~* '^[a-z][a-z0-9+.-]*:'
  );

-- Acceptance snapshots have the same shape as the contract they were taken from.
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_snapshot_chk"
  CHECK ("contractVersionSnapshot" >= 1 AND "contentSha256Snapshot" ~ '^[0-9a-f]{64}$');

-- ---------------------------------------------------------------------------------------------
-- Hand-written immutability triggers (row level; none fires on INSERT)
-- ---------------------------------------------------------------------------------------------
-- Foreign keys only ever read these tables or, for the event actor, null one column, so the
-- triggers below do not change normal foreign-key behaviour.
--
-- Known limits: a table owner or superuser can still DROP or DISABLE a trigger, set
-- session_replication_role = replica, or TRUNCATE the event or acceptance table (a row-level
-- trigger does not fire for TRUNCATE).

-- 1. "driver_operator_association_events": append-only. The ONLY UPDATE allowed is the
--    "actorUserId" foreign key's own ON DELETE SET NULL (non-NULL -> NULL, nothing else changed),
--    so that deleting a user is not blocked by the history that references them.
CREATE FUNCTION "driver_operator_association_events_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."actorUserId" IS NOT NULL
     AND NEW."actorUserId" IS NULL
     AND (to_jsonb(NEW) - 'actorUserId') = (to_jsonb(OLD) - 'actorUserId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'driver_operator_association_events is append-only: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "driver_operator_association_events_append_only"
  BEFORE UPDATE OR DELETE ON "driver_operator_association_events"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_association_events_guard"();

-- 2. "driver_operator_contract_acceptances": immutable, no exceptions (every foreign key is
--    RESTRICT, so nothing ever needs to update or delete a row).
CREATE FUNCTION "driver_operator_contract_acceptances_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contract_acceptances is immutable: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "driver_operator_contract_acceptances_immutable"
  BEFORE UPDATE OR DELETE ON "driver_operator_contract_acceptances"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_contract_acceptances_guard"();

-- 3. "driver_operator_contracts": a version is never deleted, and its content columns never
--    change. The columns are listed by name, so a column added later is NOT protected unless
--    this function is replaced (that is how future administrative metadata can stay editable).
CREATE FUNCTION "driver_operator_contracts_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'driver_operator_contracts: a contract version cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tvdeOperatorId" IS DISTINCT FROM OLD."tvdeOperatorId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
     OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
     OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
     OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes"
     OR NEW."contentSha256" IS DISTINCT FROM OLD."contentSha256"
     OR NEW."uploadedById" IS DISTINCT FROM OLD."uploadedById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'driver_operator_contracts: contract content is immutable; publish a new version'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "driver_operator_contracts_immutable"
  BEFORE UPDATE OR DELETE ON "driver_operator_contracts"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_contracts_guard"();

-- ---------------------------------------------------------------------------------------------
-- Hand-written objects (not detected by Prisma drift comparison)
-- ---------------------------------------------------------------------------------------------
--  CHECK   operator_members_permissions_not_null_chk
--  CHECK   driver_operator_contracts_content_chk
--  CHECK   driver_operator_contract_acceptances_snapshot_chk
--  TRIGGER driver_operator_association_events_append_only        (function ..._events_guard)
--  TRIGGER driver_operator_contract_acceptances_immutable        (function ..._acceptances_guard)
--  TRIGGER driver_operator_contracts_immutable                   (function ..._contracts_guard)
--
-- NOT enforced by the database (mandatory service-layer invariants, checked in the same
-- transaction as the write; a foreign key cannot express them):
--  - a contract's Operator equals its association's Operator (assignment and acceptance);
--  - an acceptance's snapshots equal the contract row's version and hash;
--  - a DRIVER acceptance is by the association's Driver; an OPERATOR acceptance is by an actor
--    authorised for that Operator;
--  - an association becomes ACTIVE only when both parties accepted its assigned contractId;
--  - an association's invitation belongs to the same Operator.
