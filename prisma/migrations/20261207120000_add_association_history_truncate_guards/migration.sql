-- Driver-Operator Association, Phase 3 Step 1 amendment: TRUNCATE protection.
--
-- Why this migration exists: the three history tables of
-- 20261207090000_add_association_contracts_schema are protected against UPDATE and DELETE by
-- ROW-level triggers. A row-level trigger runs once per affected row, and TRUNCATE does not visit
-- rows: it empties the table's storage directly, so no row-level trigger fires and the history
-- could be wiped in one statement. PostgreSQL provides a separate STATEMENT-level BEFORE TRUNCATE
-- trigger for exactly this; this migration adds one per table.
--
-- Additive only: three functions and three triggers. No table, column, index, constraint or row
-- is touched, and the existing UPDATE/DELETE triggers and their functions are unchanged. The
-- previous migration is not modified.
--
-- There is no exception and no bypass setting: TRUNCATE is always rejected, including
-- "TRUNCATE ... CASCADE" from a referenced table (PostgreSQL fires the BEFORE TRUNCATE trigger of
-- every table the cascade reaches, so truncating "driver_operator_associations" or "users" with
-- CASCADE is also rejected while these tables are involved).
--
-- Hand-written, so Prisma's drift comparison does not detect them; if one is dropped by hand
-- nothing will report it. Known limits: a table owner or superuser can still DROP or DISABLE a
-- trigger, or set session_replication_role = replica (which skips every trigger and foreign key).
-- Tests must NOT use any of those: database-backed suites use a disposable throwaway database
-- that is dropped as a whole (see docs/TESTING.md).
--
-- Objects:
--  TRIGGER driver_operator_association_events_no_truncate       (function ..._events_truncate_guard)
--  TRIGGER driver_operator_contract_acceptances_no_truncate     (function ..._acceptances_truncate_guard)
--  TRIGGER driver_operator_contracts_no_truncate                (function ..._contracts_truncate_guard)

CREATE FUNCTION "driver_operator_association_events_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_association_events is append-only: TRUNCATE rejected'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "driver_operator_association_events_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_association_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_association_events_truncate_guard"();

CREATE FUNCTION "driver_operator_contract_acceptances_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contract_acceptances is immutable: TRUNCATE rejected'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "driver_operator_contract_acceptances_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_contract_acceptances"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_contract_acceptances_truncate_guard"();

CREATE FUNCTION "driver_operator_contracts_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contracts: contract versions cannot be truncated'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "driver_operator_contracts_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_contracts"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_contracts_truncate_guard"();
