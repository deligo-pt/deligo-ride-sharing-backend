-- M2: Admin P0 primitives (Admin & Super Admin spec 1.5, 2, 3.6, 4, 6, 8; Authentication spec 6, 7.1).
--
-- 1. permissions + user_permissions: the permission catalogue and the grants that enforcement reads.
-- 2. admin_audit_logs: the authoritative, append-only administrative audit table (monthly partitions,
--    mutation and TRUNCATE guards). The legacy audit_logs table (Part 13) is NOT touched: its writers and
--    tests still delete from it, and moving ride audit onto the new table is a later step.
-- 3. admin_profiles: gains the spec 8.2 columns. Existing rows are backfilled, and administrators that
--    never got a profile get one. accessLabel and assignedRegion are kept.
-- 4. Guards: the last active SUPER_ADMIN cannot be suspended, deactivated, demoted, soft-deleted or
--    deleted (users and user_role_bindings triggers); admin_profiles.userId must name an administrator
--    and cannot change; a live PLATFORM grant belongs to an ADMIN.
--
-- SQLSTATE note: the user-facing invariants (last SUPER_ADMIN, admin profile owner, platform grant) raise
-- check_violation. Prisma reports restrict_violation (23001) as a foreign-key error and drops the message,
-- so the error code the specs name (USER_LAST_SUPER_ADMIN, ...) would never reach the application.
-- The append-only guard keeps restrict_violation, as the M0 append-only triggers do.
--
-- Locking: lock_timeout makes a blocked ALTER fail fast instead of queueing behind long transactions.
-- Prisma runs this file in one transaction, so a failure leaves nothing behind.
-- Not done here, deliberately: REVOKE UPDATE/DELETE/TRUNCATE on admin_audit_logs from the application
-- role (the role name is deployment-specific; see the M2 notes) and the partition-detach role.

SET lock_timeout = '5s';
SET statement_timeout = '15min';

-- CreateEnum
CREATE TYPE "AdminDepartment" AS ENUM ('OPERATIONS', 'COMPLIANCE', 'SUPPORT', 'FINANCE', 'SECURITY_PRIVACY', 'PLATFORM_ADMINISTRATION');

-- CreateEnum
CREATE TYPE "AdminOnboardingStatus" AS ENUM ('INVITED', 'MFA_PENDING', 'ACTIVATED');

-- CreateEnum
CREATE TYPE "AdminAuditActorType" AS ENUM ('ADMIN', 'SUPER_ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AdminAuditAction" AS ENUM ('CREATE', 'UPDATE', 'STATUS_CHANGE', 'GRANT', 'REVOKE', 'APPROVE', 'REJECT', 'CANCEL', 'EXECUTE', 'OVERRIDE', 'EXPORT', 'VERIFY', 'DENY');

-- CreateEnum
CREATE TYPE "AdminAuditResult" AS ENUM ('SUCCESS', 'FAILURE', 'DENIED');

-- CreateEnum
CREATE TYPE "AdminAuditSeverity" AS ENUM ('INFO', 'NOTICE', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "PermissionScopeType" AS ENUM ('PLATFORM', 'OPERATOR');

-- AlterTable
ALTER TABLE "admin_profiles" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "anonymizedAt" TIMESTAMP(3),
ADD COLUMN     "createdByUserId" TEXT,
ADD COLUMN     "department" "AdminDepartment",
ADD COLUMN     "desiredPermissionsDigest" TEXT,
ADD COLUMN     "displayName" TEXT,
ADD COLUMN     "extraPermissionCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "jobTitle" TEXT,
ADD COLUMN     "lastDriftCheckAt" TIMESTAMP(3),
ADD COLUMN     "onboardingStatus" "AdminOnboardingStatus" NOT NULL DEFAULT 'INVITED',
ADD COLUMN     "onboardingStatusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "admin_audit_logs" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorType" "AdminAuditActorType" NOT NULL,
    "actorUserId" TEXT,
    "actorAdminProfileId" TEXT,
    "actorRole" "UserRole",
    "sessionId" TEXT,
    "module" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "action" "AdminAuditAction" NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT,
    "targetUserId" TEXT,
    "result" "AdminAuditResult" NOT NULL,
    "severity" "AdminAuditSeverity" NOT NULL,
    "permissionCode" TEXT,
    "stepUpScope" TEXT,
    "stepUpVerifiedAt" TIMESTAMP(3),
    "reason" TEXT,
    "changedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "beforeSummary" JSONB,
    "afterSummary" JSONB,
    "makerCheckerRequestId" TEXT,
    "correlationId" TEXT NOT NULL,
    "requestId" TEXT,
    "sourceEventId" TEXT,
    "correctsEntryId" TEXT,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "entryHash" TEXT NOT NULL,

    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id","occurredAt")
) PARTITION BY RANGE ("occurredAt");

-- CreateTable
CREATE TABLE "permissions" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "scopeType" "PermissionScopeType" NOT NULL,
    "isSensitive" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_permissions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "scopeType" "PermissionScopeType" NOT NULL,
    "operatorMemberId" TEXT,
    "scopeKey" TEXT NOT NULL,
    "grantedByUserId" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "admin_audit_logs_occurredAt_idx" ON "admin_audit_logs"("occurredAt" DESC);

-- CreateIndex
CREATE INDEX "admin_audit_logs_actorUserId_occurredAt_idx" ON "admin_audit_logs"("actorUserId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "admin_audit_logs_targetUserId_occurredAt_idx" ON "admin_audit_logs"("targetUserId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "admin_audit_logs_resourceType_resourceId_occurredAt_idx" ON "admin_audit_logs"("resourceType", "resourceId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "admin_audit_logs_eventType_occurredAt_idx" ON "admin_audit_logs"("eventType", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "admin_audit_logs_makerCheckerRequestId_idx" ON "admin_audit_logs"("makerCheckerRequestId");

-- CreateIndex
CREATE INDEX "admin_audit_logs_correlationId_idx" ON "admin_audit_logs"("correlationId");

-- CreateIndex
CREATE INDEX "admin_audit_logs_seq_idx" ON "admin_audit_logs"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE INDEX "permissions_domain_isActive_idx" ON "permissions"("domain", "isActive");

-- CreateIndex
CREATE INDEX "user_permissions_userId_revokedAt_idx" ON "user_permissions"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "user_permissions_operatorMemberId_idx" ON "user_permissions"("operatorMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "user_permissions_userId_permissionId_scopeKey_key" ON "user_permissions"("userId", "permissionId", "scopeKey");

-- CreateIndex
CREATE INDEX "admin_profiles_department_idx" ON "admin_profiles"("department");

-- CreateIndex
CREATE INDEX "admin_profiles_onboardingStatus_idx" ON "admin_profiles"("onboardingStatus");

-- AddForeignKey
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actorAdminProfileId_fkey" FOREIGN KEY ("actorAdminProfileId") REFERENCES "admin_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_operatorMemberId_fkey" FOREIGN KEY ("operatorMemberId") REFERENCES "operator_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_profiles" ADD CONSTRAINT "admin_profiles_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- Backfills and raw-SQL guarantees (Prisma cannot express these)
-- ---------------------------------------------------------------------------------------------

-- admin_profiles ---------------------------------------------------------------------------------

-- Administrators that never got a profile (spec 2.1 rule 4: that is a defect). Created before the
-- guard triggers exist; backfilled below with the rest.
INSERT INTO "admin_profiles" ("id", "userId", "accessLabel", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u."id", CASE WHEN u."role" = 'SUPER_ADMIN' THEN NULL ELSE 'SUPPORT'::"AccessLabel" END, now(), now()
  FROM "users" u
 WHERE u."role" IN ('ADMIN', 'SUPER_ADMIN')
   AND NOT EXISTS (SELECT 1 FROM "admin_profiles" p WHERE p."userId" = u."id");

-- Department is an organisational label only. SUPPORT label -> SUPPORT, SUPER_ADMIN -> platform
-- administration, anything else -> operations. Changing it later is a Tier 1 action.
UPDATE "admin_profiles" p
   SET "department" = CASE
         WHEN u."role" = 'SUPER_ADMIN' THEN 'PLATFORM_ADMINISTRATION'::"AdminDepartment"
         WHEN p."accessLabel" = 'SUPPORT' THEN 'SUPPORT'::"AdminDepartment"
         ELSE 'OPERATIONS'::"AdminDepartment"
       END,
       "displayName" = NULLIF(btrim(concat_ws(' ', u."firstName", u."lastName")), ''),
       "createdByUserId" = u."createdById",
       -- No MFA enrolment exists in this codebase yet, so no existing administrator is ACTIVATED
       -- (spec 3.1: ACTIVATED means at least one factor is enrolled). An account still waiting for
       -- verification is INVITED; every other one is MFA_PENDING. This is a mirror, never the authority.
       "onboardingStatus" = CASE WHEN u."status" = 'PENDING_VERIFICATION' THEN 'INVITED'::"AdminOnboardingStatus"
                                 ELSE 'MFA_PENDING'::"AdminOnboardingStatus" END
  FROM "users" u
 WHERE u."id" = p."userId";

ALTER TABLE "admin_profiles" ALTER COLUMN "department" SET NOT NULL;

ALTER TABLE "admin_profiles"
  ADD CONSTRAINT "admin_profiles_displayName_len_chk" CHECK ("displayName" IS NULL OR char_length("displayName") BETWEEN 1 AND 120),
  ADD CONSTRAINT "admin_profiles_version_chk" CHECK ("version" >= 0),
  ADD CONSTRAINT "admin_profiles_activatedAt_chk" CHECK ("activatedAt" IS NULL OR "onboardingStatus" = 'ACTIVATED'),
  ADD CONSTRAINT "admin_profiles_anonymized_chk" CHECK ("anonymizedAt" IS NULL OR ("displayName" IS NULL AND "jobTitle" IS NULL));

-- A profile belongs to an administrator, and never changes owner (spec 2.1 rule 1, 8.2). A foreign key
-- cannot say "a User holding an admin role", so the guard does. The legacy users.role is the authority
-- until the role bindings take over (M4).
CREATE OR REPLACE FUNCTION admin_profiles_owner_guard() RETURNS trigger AS $$
DECLARE
  m2_role "UserRole";
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."userId" IS DISTINCT FROM OLD."userId" THEN
    RAISE EXCEPTION 'ADMIN_PROFILE_USER_IMMUTABLE: admin_profiles.userId cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT u."role" INTO m2_role FROM "users" u WHERE u."id" = NEW."userId";
    IF m2_role IS NULL OR m2_role NOT IN ('ADMIN', 'SUPER_ADMIN') THEN
      RAISE EXCEPTION 'ADMIN_PROFILE_USER_NOT_ADMIN: user % does not hold an administrator role', NEW."userId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "admin_profiles_owner" ON "admin_profiles";
CREATE TRIGGER "admin_profiles_owner"
  BEFORE INSERT OR UPDATE OF "userId" ON "admin_profiles"
  FOR EACH ROW EXECUTE FUNCTION admin_profiles_owner_guard();

-- user_permissions -------------------------------------------------------------------------------

ALTER TABLE "user_permissions"
  ADD CONSTRAINT "user_permissions_scope_chk" CHECK (
    ("scopeType" = 'PLATFORM' AND "operatorMemberId" IS NULL AND "scopeKey" = 'PLATFORM')
    OR ("scopeType" = 'OPERATOR' AND "operatorMemberId" IS NOT NULL AND "scopeKey" = "operatorMemberId")
  ),
  ADD CONSTRAINT "user_permissions_revocation_chk" CHECK ("revokedAt" IS NOT NULL OR "revokedByUserId" IS NULL);

ALTER TABLE "permissions"
  ADD CONSTRAINT "permissions_code_format_chk" CHECK ("code" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*:[a-z][a-z0-9]*(-[a-z0-9]+)*:[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  ADD CONSTRAINT "permissions_code_parts_chk" CHECK ("code" = "domain" || ':' || "resource" || ':' || "action"),
  ADD CONSTRAINT "permissions_domain_scope_chk" CHECK (
    ("domain" = 'admin' AND "scopeType" = 'PLATFORM') OR ("domain" = 'fleet' AND "scopeType" = 'OPERATOR')
  );

-- Only an ADMIN holds explicit platform grants (Authentication 6.7: never to a non-admin user).
-- SUPER_ADMIN authority is implicit and needs no rows. Revoked rows are history and are not checked.
CREATE OR REPLACE FUNCTION user_permissions_platform_admin_guard() RETURNS trigger AS $$
DECLARE
  m2_role "UserRole";
BEGIN
  IF NEW."scopeType" = 'PLATFORM' AND NEW."revokedAt" IS NULL THEN
    SELECT u."role" INTO m2_role FROM "users" u WHERE u."id" = NEW."userId";
    IF m2_role IS DISTINCT FROM 'ADMIN' THEN
      RAISE EXCEPTION 'RBAC_PERMISSION_NOT_GRANTABLE: a platform permission can only be granted to an ADMIN (user % is %)', NEW."userId", COALESCE(m2_role::text, 'unknown')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "user_permissions_platform_admin_only" ON "user_permissions";
CREATE TRIGGER "user_permissions_platform_admin_only"
  BEFORE INSERT OR UPDATE OF "userId", "scopeType", "revokedAt" ON "user_permissions"
  FOR EACH ROW EXECUTE FUNCTION user_permissions_platform_admin_guard();

-- Last active SUPER_ADMIN --------------------------------------------------------------------------
-- Authentication 3.4 / 11.3: at least one ACTIVE SUPER_ADMIN always exists. The application checks this
-- first (and returns a readable error); these triggers make it hold for every writer, including a
-- script or a console session. Both take the same advisory lock the application uses, so concurrent
-- changes queue up instead of each seeing the other's old state.
--
-- "Active SUPER_ADMIN" = users.role = 'SUPER_ADMIN' AND status = 'ACTIVE' AND NOT isDeleted. The check
-- fires only when the row being changed currently IS one and the change makes it stop being one.

CREATE OR REPLACE FUNCTION is_active_super_admin(m2_role "UserRole", m2_status "UserStatus", m2_deleted boolean) RETURNS boolean AS $$
  SELECT m2_role = 'SUPER_ADMIN' AND m2_status = 'ACTIVE' AND NOT m2_deleted;
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION assert_other_active_super_admin(m2_user_id text, m2_what text) RETURNS void AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('deligo:super-admin-status'));
  IF NOT EXISTS (
    SELECT 1 FROM "users" u
     WHERE u."id" <> m2_user_id AND is_active_super_admin(u."role", u."status", u."isDeleted")
  ) THEN
    RAISE EXCEPTION 'USER_LAST_SUPER_ADMIN: % would leave the platform without an active SUPER_ADMIN', m2_what
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION users_last_super_admin_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF is_active_super_admin(OLD."role", OLD."status", OLD."isDeleted") THEN
      PERFORM assert_other_active_super_admin(OLD."id", 'deleting the last active SUPER_ADMIN');
    END IF;
    RETURN OLD;
  END IF;
  IF is_active_super_admin(OLD."role", OLD."status", OLD."isDeleted")
     AND NOT is_active_super_admin(NEW."role", NEW."status", NEW."isDeleted") THEN
    PERFORM assert_other_active_super_admin(
      OLD."id",
      CASE WHEN NEW."role" <> OLD."role" THEN 'demoting the last active SUPER_ADMIN'
           WHEN NEW."isDeleted" THEN 'deleting the last active SUPER_ADMIN'
           ELSE 'suspending or deactivating the last active SUPER_ADMIN' END);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "users_last_super_admin" ON "users";
CREATE TRIGGER "users_last_super_admin"
  BEFORE UPDATE OF "role", "status", "isDeleted" OR DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_last_super_admin_guard();

-- Revoking the SUPER_ADMIN binding of the last active SUPER_ADMIN is the same removal by another door.
CREATE OR REPLACE FUNCTION user_role_bindings_last_super_admin_guard() RETURNS trigger AS $$
DECLARE
  m2_holder RECORD;
BEGIN
  IF OLD."role" <> 'SUPER_ADMIN' OR OLD."revokedAt" IS NOT NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."revokedAt" IS NULL AND NEW."role" = OLD."role" AND NEW."userId" = OLD."userId" THEN
    RETURN NEW;
  END IF;
  SELECT u."role", u."status", u."isDeleted" INTO m2_holder FROM "users" u WHERE u."id" = OLD."userId";
  IF FOUND AND is_active_super_admin(m2_holder."role", m2_holder."status", m2_holder."isDeleted") THEN
    PERFORM assert_other_active_super_admin(OLD."userId", 'revoking the SUPER_ADMIN role of the last active SUPER_ADMIN');
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "user_role_bindings_last_super_admin" ON "user_role_bindings";
CREATE TRIGGER "user_role_bindings_last_super_admin"
  BEFORE UPDATE OF "revokedAt", "role", "userId" OR DELETE ON "user_role_bindings"
  FOR EACH ROW EXECUTE FUNCTION user_role_bindings_last_super_admin_guard();

-- admin_audit_logs -------------------------------------------------------------------------------

ALTER TABLE "admin_audit_logs"
  ADD CONSTRAINT "admin_audit_logs_actor_chk" CHECK ("actorType" = 'SYSTEM' OR "actorUserId" IS NOT NULL),
  ADD CONSTRAINT "admin_audit_logs_hash_chk" CHECK ("entryHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "admin_audit_logs_event_type_chk" CHECK ("eventType" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  ADD CONSTRAINT "admin_audit_logs_reason_len_chk" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 3 AND 500),
  ADD CONSTRAINT "admin_audit_logs_summary_size_chk" CHECK (
    ("beforeSummary" IS NULL OR octet_length("beforeSummary"::text) <= 8192)
    AND ("afterSummary" IS NULL OR octet_length("afterSummary"::text) <= 8192)
  ),
  ADD CONSTRAINT "admin_audit_logs_schema_version_chk" CHECK ("schemaVersion" >= 1);

CREATE UNIQUE INDEX "admin_audit_logs_module_sourceEventId_occurredAt_key"
  ON "admin_audit_logs" ("module", "sourceEventId", "occurredAt") WHERE "sourceEventId" IS NOT NULL;

CREATE INDEX "admin_audit_logs_severity_occurredAt_high_idx"
  ON "admin_audit_logs" ("severity", "occurredAt" DESC) WHERE "severity" IN ('HIGH', 'CRITICAL');

-- Append-only: no UPDATE, no DELETE, no TRUNCATE (spec 6.4). A row trigger on the partitioned parent is
-- cloned onto every partition. A mistaken entry is corrected by a compensating entry (correctsEntryId).
CREATE OR REPLACE FUNCTION admin_audit_logs_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "admin_audit_logs_append_only" ON "admin_audit_logs";
CREATE TRIGGER "admin_audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "admin_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION admin_audit_logs_guard();

CREATE OR REPLACE FUNCTION admin_audit_logs_truncate_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only: TRUNCATE rejected'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

-- Statement triggers are not cloned onto partitions, so the parent and every partition get their own.
DROP TRIGGER IF EXISTS "admin_audit_logs_no_truncate" ON "admin_audit_logs";
CREATE TRIGGER "admin_audit_logs_no_truncate"
  BEFORE TRUNCATE ON "admin_audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_logs_truncate_guard();

-- One partition per UTC month. Idempotent. The application calls admin_audit_logs_ensure_partitions at
-- startup; the later archive job (spec 6.8) keeps the next months created. The default partition is the
-- safety net, so an insert can never fail for want of a partition. (A month cannot be created while the
-- default partition holds rows for it; the function then raises, which is the signal to move them.)
CREATE OR REPLACE FUNCTION admin_audit_logs_create_partition(m2_month date) RETURNS text AS $$
DECLARE
  m2_from date := date_trunc('month', m2_month)::date;
  m2_to date := (date_trunc('month', m2_month) + interval '1 month')::date;
  m2_name text := format('admin_audit_logs_y%sm%s', to_char(m2_from, 'YYYY'), to_char(m2_from, 'MM'));
BEGIN
  IF to_regclass(format('%I', m2_name)) IS NULL THEN
    EXECUTE format('CREATE TABLE %I PARTITION OF "admin_audit_logs" FOR VALUES FROM (%L) TO (%L)', m2_name, m2_from, m2_to);
    EXECUTE format('CREATE TRIGGER "no_truncate" BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_logs_truncate_guard()', m2_name);
  END IF;
  RETURN m2_name;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION admin_audit_logs_ensure_partitions(m2_months_ahead integer DEFAULT 3) RETURNS integer AS $$
DECLARE
  m2_i integer;
  m2_before integer;
  m2_after integer;
BEGIN
  SELECT count(*) INTO m2_before FROM pg_inherits WHERE inhparent = 'admin_audit_logs'::regclass;
  FOR m2_i IN -1..GREATEST(m2_months_ahead, 0) LOOP
    PERFORM admin_audit_logs_create_partition((date_trunc('month', now()) + make_interval(months => m2_i))::date);
  END LOOP;
  SELECT count(*) INTO m2_after FROM pg_inherits WHERE inhparent = 'admin_audit_logs'::regclass;
  RETURN m2_after - m2_before;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE "admin_audit_logs_default" PARTITION OF "admin_audit_logs" DEFAULT;
CREATE TRIGGER "no_truncate" BEFORE TRUNCATE ON "admin_audit_logs_default"
  FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_logs_truncate_guard();

-- Deterministic initial window: December 2026 through December 2028.
SELECT admin_audit_logs_create_partition(m::date)
  FROM generate_series('2026-12-01'::date, '2028-12-01'::date, interval '1 month') AS m;

DO $$
DECLARE
  m2_no_department bigint;
BEGIN
  SELECT count(*) INTO m2_no_department FROM "admin_profiles" WHERE "department" IS NULL;
  IF m2_no_department > 0 THEN
    RAISE EXCEPTION 'M2: % admin_profiles row(s) have no department after backfill', m2_no_department;
  END IF;
END $$;

RESET lock_timeout;
RESET statement_timeout;
