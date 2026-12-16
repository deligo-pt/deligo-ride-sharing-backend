-- M1: Identity contract (Authentication spec 2.2, 3.1, 7.1; ADR-001, ADR-002).
--
-- 1. UserStatus gains DELETED_ANONYMIZED (terminal). Users gain statusReason, statusChangedAt,
--    statusChangedByUserId, anonymizedAt and version.
-- 2. UserRoleBinding (table user_role_bindings) becomes the record of which roles a User holds. It is
--    backfilled from users.role. users.role stays as the transitional primary/legacy role, and a trigger
--    keeps a live binding for it, so existing writers and readers need no change.
-- 3. ADMIN / SUPER_ADMIN isolation is enforced by a trigger as the second line of defence (spec 2.2 rule 4).
-- 4. recurring_ride_profiles gains customerId (CustomerProfile.id) and is backfilled from userId.
--
-- Locking: lock_timeout makes a blocked ALTER fail fast instead of queueing behind long transactions
-- (and so blocking every later query on the table). Prisma runs this file in one transaction, so a
-- failure leaves nothing behind. Re-deploy after `prisma migrate resolve --rolled-back`.
-- ALTER TYPE ... ADD VALUE is allowed inside the transaction; the new value is not used in this file.
-- IF NOT EXISTS keeps a re-apply after a manual rollback working (PostgreSQL cannot drop an enum value).

SET lock_timeout = '5s';
SET statement_timeout = '15min';

-- CreateEnum
CREATE TYPE "RoleGrantSource" AS ENUM ('SELF_SIGNUP', 'INVITATION', 'ADMIN_ASSIGNMENT', 'SYSTEM_BOOTSTRAP');

-- AlterEnum
ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'DELETED_ANONYMIZED';

-- AlterTable
ALTER TABLE "recurring_ride_profiles" ADD COLUMN     "customerId" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "anonymizedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedByUserId" TEXT,
ADD COLUMN     "statusReason" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "user_role_bindings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "grantSource" "RoleGrantSource" NOT NULL,
    "invitationId" TEXT,
    "grantedByUserId" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revokeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_role_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_role_bindings_role_idx" ON "user_role_bindings"("role");

-- CreateIndex
CREATE INDEX "user_role_bindings_userId_revokedAt_idx" ON "user_role_bindings"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "user_role_bindings_userId_role_key" ON "user_role_bindings"("userId", "role");

-- CreateIndex
CREATE INDEX "recurring_ride_profiles_customerId_isActive_idx" ON "recurring_ride_profiles"("customerId", "isActive");

-- CreateIndex
CREATE INDEX "users_status_idx" ON "users"("status");

-- AddForeignKey
ALTER TABLE "recurring_ride_profiles" ADD CONSTRAINT "recurring_ride_profiles_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_statusChangedByUserId_fkey" FOREIGN KEY ("statusChangedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role_bindings" ADD CONSTRAINT "user_role_bindings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role_bindings" ADD CONSTRAINT "user_role_bindings_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role_bindings" ADD CONSTRAINT "user_role_bindings_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Backfills and raw-SQL guarantees (Prisma cannot express these)
-- ---------------------------------------------------------------------------------------------

-- statusChangedAt: the last time the row changed is the best available history for existing users.
UPDATE "users" SET "statusChangedAt" = "updatedAt" WHERE "statusChangedAt" IS NULL;
ALTER TABLE "users" ALTER COLUMN "statusChangedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "users" ALTER COLUMN "statusChangedAt" SET NOT NULL;

-- A revoked binding states when it was revoked; an active binding carries no revocation data.
ALTER TABLE "user_role_bindings"
  ADD CONSTRAINT "user_role_bindings_revocation_chk"
  CHECK ("revokedAt" IS NOT NULL OR ("revokedByUserId" IS NULL AND "revokeReason" IS NULL));

-- ADMIN and SUPER_ADMIN cannot share a User with any other live role, nor with each other.
-- The User row is locked first so two concurrent grants for the same User are serialised.
CREATE OR REPLACE FUNCTION user_role_bindings_admin_isolation_guard() RETURNS trigger AS $$
DECLARE
  m1_conflict "UserRole";
BEGIN
  IF NEW."revokedAt" IS NOT NULL THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM "users" WHERE "id" = NEW."userId" FOR UPDATE;

  IF NEW."role" IN ('ADMIN', 'SUPER_ADMIN') THEN
    SELECT b."role" INTO m1_conflict FROM "user_role_bindings" b
     WHERE b."userId" = NEW."userId" AND b."revokedAt" IS NULL AND b."role" <> NEW."role" AND b."id" <> NEW."id"
     LIMIT 1;
  ELSE
    SELECT b."role" INTO m1_conflict FROM "user_role_bindings" b
     WHERE b."userId" = NEW."userId" AND b."revokedAt" IS NULL AND b."role" IN ('ADMIN', 'SUPER_ADMIN') AND b."id" <> NEW."id"
     LIMIT 1;
  END IF;

  IF m1_conflict IS NOT NULL THEN
    RAISE EXCEPTION 'USER_ROLE_CONFLICT_ADMIN_ISOLATION: % cannot be combined with live role %', NEW."role", m1_conflict
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "user_role_bindings_admin_isolation" ON "user_role_bindings";
CREATE TRIGGER "user_role_bindings_admin_isolation"
  BEFORE INSERT OR UPDATE OF "role", "revokedAt" ON "user_role_bindings"
  FOR EACH ROW EXECUTE FUNCTION user_role_bindings_admin_isolation_guard();

-- Backfill: one binding per existing User, from the legacy users.role. Soft-deleted users get a
-- revoked binding so the history is complete but nothing live remains.
INSERT INTO "user_role_bindings"
  ("id", "userId", "role", "grantSource", "grantedAt", "revokedAt", "revokeReason", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u."id", u."role", 'SYSTEM_BOOTSTRAP', u."createdAt",
       CASE WHEN u."isDeleted" THEN COALESCE(u."deletedAt", now()) END,
       CASE WHEN u."isDeleted" THEN 'LEGACY_SOFT_DELETED' END,
       now(), now()
  FROM "users" u
ON CONFLICT ("userId", "role") DO NOTHING;

-- Transitional: while users.role exists, every User keeps a live binding for it, whichever code path
-- (service, seed script, test fixture) wrote the row. Dropped together with users.role.
-- The legacy column holds one role, so moving a User OFF an administrator role means the administrator
-- role is gone: that binding is revoked (isolation would otherwise refuse the new role). Moving between
-- non-admin roles keeps the earlier binding, because those roles may be combined.
CREATE OR REPLACE FUNCTION users_sync_primary_role_binding() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."role" IN ('ADMIN', 'SUPER_ADMIN') THEN
    UPDATE "user_role_bindings"
       SET "revokedAt" = now(), "revokeReason" = 'LEGACY_ROLE_CHANGED', "updatedAt" = now()
     WHERE "userId" = NEW."id" AND "role" = OLD."role" AND "revokedAt" IS NULL;
  END IF;

  INSERT INTO "user_role_bindings"
    ("id", "userId", "role", "grantSource", "grantedAt", "createdAt", "updatedAt")
  VALUES (gen_random_uuid()::text, NEW."id", NEW."role", 'SYSTEM_BOOTSTRAP', now(), now(), now())
  ON CONFLICT ("userId", "role") DO UPDATE
    SET "revokedAt" = NULL, "revokedByUserId" = NULL, "revokeReason" = NULL, "updatedAt" = now()
    WHERE "user_role_bindings"."revokedAt" IS NOT NULL AND NOT NEW."isDeleted";
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "users_sync_primary_role_binding_ins" ON "users";
CREATE TRIGGER "users_sync_primary_role_binding_ins"
  AFTER INSERT ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_sync_primary_role_binding();

DROP TRIGGER IF EXISTS "users_sync_primary_role_binding_upd" ON "users";
CREATE TRIGGER "users_sync_primary_role_binding_upd"
  AFTER UPDATE OF "role" ON "users"
  FOR EACH ROW WHEN (OLD."role" IS DISTINCT FROM NEW."role")
  EXECUTE FUNCTION users_sync_primary_role_binding();

-- Every status change, from whichever code path, stamps statusChangedAt and bumps the optimistic-lock
-- version unless the statement set them itself. The admin service supplies actor and reason. A change
-- that supplies neither (KYC review, OTP activation, system jobs: writers that M4 centralises) must not
-- inherit the previous actor's name, so both are cleared. Known edge: an admin who repeats a change with
-- the same reason (or none) is recorded as the system until M4 writes through one transition service.
CREATE OR REPLACE FUNCTION users_status_change_stamp() RETURNS trigger AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NEW."statusChangedAt" IS NOT DISTINCT FROM OLD."statusChangedAt" THEN
      NEW."statusChangedAt" := now();
    END IF;
    IF NEW."version" IS NOT DISTINCT FROM OLD."version" THEN
      NEW."version" := OLD."version" + 1;
    END IF;
    IF NEW."statusChangedByUserId" IS NOT DISTINCT FROM OLD."statusChangedByUserId"
       AND NEW."statusReason" IS NOT DISTINCT FROM OLD."statusReason" THEN
      NEW."statusChangedByUserId" := NULL;
      NEW."statusReason" := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "users_status_change_stamp" ON "users";
CREATE TRIGGER "users_status_change_stamp"
  BEFORE UPDATE OF "status" ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_status_change_stamp();

-- ADR-001: recurring profiles belong to the Customer. Rows whose account has no CustomerProfile keep
-- customerId NULL; the count is reported so it can be reviewed.
UPDATE "recurring_ride_profiles" r
   SET "customerId" = c."id"
  FROM "customer_profiles" c
 WHERE c."userId" = r."userId" AND r."customerId" IS NULL;

DO $$
DECLARE m1_orphans bigint;
BEGIN
  SELECT count(*) INTO m1_orphans FROM "recurring_ride_profiles" WHERE "customerId" IS NULL;
  IF m1_orphans > 0 THEN
    RAISE NOTICE 'M1: % recurring_ride_profiles row(s) have no CustomerProfile and keep customerId NULL', m1_orphans;
  END IF;
END $$;

RESET lock_timeout;
RESET statement_timeout;
