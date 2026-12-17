-- FareAdjustment rows are protected from updates on financial fields. Hard deletion is only used by
-- the Ride cascade (application code never deletes an adjustment directly), so allow the cascade.
DROP TRIGGER IF EXISTS "fare_adjustments_no_delete_trigger" ON "fare_adjustments";
