-- Fleet Manager permissions are a non-null array. Prisma models scalar lists as non-nullable, but
-- the column added in the Part 6 lifecycle migration inherited PostgreSQL's nullable default.
-- Backfill any row written as NULL and make the invariant explicit.
UPDATE "operator_members"
SET "permissions" = ARRAY[]::"FleetManagerPermission"[]
WHERE "permissions" IS NULL;

ALTER TABLE "operator_members"
  ALTER COLUMN "permissions" SET NOT NULL;
