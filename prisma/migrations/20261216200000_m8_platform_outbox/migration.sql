-- The relay compares these with the UTC clock. Rows written by triggers take the column default, so
-- the default must be UTC whatever time zone the database session uses.
ALTER TABLE "outbox_events"
  ALTER COLUMN "occurredAt" SET DEFAULT timezone('utc'::text, now()),
  ALTER COLUMN "availableAt" SET DEFAULT timezone('utc'::text, now()),
  ALTER COLUMN "createdAt" SET DEFAULT timezone('utc'::text, now());

-- `customer.registered`: a Customer is created by the application and by the role trigger alike.
CREATE OR REPLACE FUNCTION customer_profiles_registered_event() RETURNS trigger AS $$
BEGIN
  INSERT INTO "outbox_events" ("eventName", "aggregateType", "aggregateId", "correlationId", "payload")
  VALUES (
    'customer.registered', 'CUSTOMER', NEW."id",
    NULLIF(current_setting('app.correlation_id', true), ''),
    jsonb_build_object('customerId', NEW."id", 'userId', NEW."userId"));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "customer_profiles_registered_event_trg"
  AFTER INSERT ON "customer_profiles"
  FOR EACH ROW EXECUTE FUNCTION customer_profiles_registered_event();
