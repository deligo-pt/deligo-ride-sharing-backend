-- A scope may have one ACTIVE configuration and one SCHEDULED successor at a time (Part 16 §5.3,
-- §5.4, §24.2). The scheduled successor replaces the active config when its effective time arrives.

DROP INDEX IF EXISTS "pricing_configs_one_live_per_scope_idx";

CREATE UNIQUE INDEX "pricing_configs_one_active_per_scope_idx"
  ON "pricing_configs" ("serviceType", "vehicleCategory", "serviceAreaId") NULLS NOT DISTINCT
  WHERE "status" = 'ACTIVE';

CREATE UNIQUE INDEX "pricing_configs_one_scheduled_per_scope_idx"
  ON "pricing_configs" ("serviceType", "vehicleCategory", "serviceAreaId") NULLS NOT DISTINCT
  WHERE "status" = 'SCHEDULED';
