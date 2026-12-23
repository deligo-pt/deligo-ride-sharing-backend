-- The account a payout was sent to can never be rewritten: another account is another destination.
CREATE OR REPLACE FUNCTION "driver_payout_destinations_guard"() RETURNS trigger AS $$
BEGIN
  IF (NEW."driverId", NEW."destinationType", NEW."accountHolderName", NEW."bankName",
      NEW."encryptedAccountDetails", NEW."accountLast4", NEW."countryCode",
      NEW."accountFingerprint", NEW."currency")
     IS DISTINCT FROM
     (OLD."driverId", OLD."destinationType", OLD."accountHolderName", OLD."bankName",
      OLD."encryptedAccountDetails", OLD."accountLast4", OLD."countryCode",
      OLD."accountFingerprint", OLD."currency") THEN
    RAISE EXCEPTION 'The account details of a payout destination are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "driver_payout_destinations_immutable" BEFORE UPDATE ON "driver_payout_destinations"
  FOR EACH ROW EXECUTE FUNCTION "driver_payout_destinations_guard"();
