-- Human-readable reference codes for Customers, Drivers and TVDE Operators: <PREFIX>-XXXXXXXX (eight uppercase hex characters).
-- Primary keys are unchanged. Existing rows are filled here, so no separate backfill script is needed.

-- 1. New columns, nullable and uniquely indexed first, so the backfill can look codes up.
ALTER TABLE "driver_profiles" ADD COLUMN "driverReference" TEXT;
ALTER TABLE "tvde_operators" ADD COLUMN "operatorReference" TEXT;

CREATE UNIQUE INDEX "driver_profiles_driverReference_key" ON "driver_profiles"("driverReference");
CREATE UNIQUE INDEX "tvde_operators_operatorReference_key" ON "tvde_operators"("operatorReference");

-- 2. Backfill the new columns, one row at a time so a repeated code is simply drawn again.
DO $$
DECLARE
  target RECORD;
  pending RECORD;
  code text;
  taken boolean;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('driver_profiles', 'driverReference', 'D'),
      ('tvde_operators', 'operatorReference', 'TO')
    ) AS v(tbl, col, prefix)
  LOOP
    FOR pending IN EXECUTE format('SELECT "id" FROM %I WHERE %I IS NULL', target.tbl, target.col)
    LOOP
      LOOP
        code := target.prefix || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE %I = $1)', target.tbl, target.col)
          INTO taken USING code;
        EXIT WHEN NOT taken;
      END LOOP;
      EXECUTE format('UPDATE %I SET %I = $1 WHERE "id" = $2', target.tbl, target.col)
        USING code, pending."id";
    END LOOP;
  END LOOP;
END $$;

-- 3. Customer references move from CUS-<12> to C-<8>. The new code keeps the first eight characters
--    of the old one, so a reference somebody wrote down can still be recognised.
DO $$
DECLARE
  pending RECORD;
  code text;
BEGIN
  FOR pending IN
    SELECT "id", "customerReference" AS old FROM "customer_profiles" WHERE "customerReference" LIKE 'CUS-%'
  LOOP
    code := 'C-' || substr(pending.old, 5, 8);
    WHILE EXISTS (SELECT 1 FROM "customer_profiles" WHERE "customerReference" = code) LOOP
      code := 'C-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    END LOOP;
    UPDATE "customer_profiles" SET "customerReference" = code WHERE "id" = pending."id";
  END LOOP;
END $$;

-- 4. Defaults, for rows created without an application-supplied code, then NOT NULL.
ALTER TABLE "customer_profiles" ALTER COLUMN "customerReference"
  SET DEFAULT ('C-'::text || upper("substring"(replace((gen_random_uuid())::text, '-'::text, ''::text), 1, 8)));
ALTER TABLE "driver_profiles"
  ALTER COLUMN "driverReference" SET DEFAULT ('D-'::text || upper("substring"(replace((gen_random_uuid())::text, '-'::text, ''::text), 1, 8))),
  ALTER COLUMN "driverReference" SET NOT NULL;
ALTER TABLE "tvde_operators"
  ALTER COLUMN "operatorReference" SET DEFAULT ('TO-'::text || upper("substring"(replace((gen_random_uuid())::text, '-'::text, ''::text), 1, 8))),
  ALTER COLUMN "operatorReference" SET NOT NULL;

-- 5. The database's own Customer provisioning (role bound to an existing account) retries too: a
--    taken reference must not leave the account without its Customer.
CREATE OR REPLACE FUNCTION customer_provision(p_user_id text) RETURNS void AS $$
BEGIN
  FOR attempt IN 1..5 LOOP
    INSERT INTO "customer_profiles" ("id", "userId", "updatedAt")
    VALUES (gen_random_uuid()::text, p_user_id, now())
    ON CONFLICT DO NOTHING;
    EXIT WHEN EXISTS (SELECT 1 FROM "customer_profiles" WHERE "userId" = p_user_id);
  END LOOP;
END;
$$ LANGUAGE plpgsql;
