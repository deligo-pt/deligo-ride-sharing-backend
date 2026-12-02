-- Sprint 2: eligibility history and database-level protection against multiple active rides.
-- Forward-only and additive: no existing column or row is changed. One implicit transaction.

-- ============================================================================================
-- Pre-flight: the new unique indexes cannot be built over rows that already break them.
-- Fail with a readable message (counts only) instead of an index error. Nothing is modified.
-- ============================================================================================
DO $$
DECLARE
  drivers_over int;
  customers_over int;
BEGIN
  SELECT count(*) INTO drivers_over FROM (
    SELECT "driverProfileId" FROM "rides"
    WHERE "driverProfileId" IS NOT NULL AND "status" IN ('ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'EMERGENCY')
    GROUP BY "driverProfileId" HAVING count(*) > 1
  ) d;
  SELECT count(*) INTO customers_over FROM (
    SELECT "customerId" FROM "rides"
    WHERE "status" IN ('REQUESTED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'EMERGENCY')
    GROUP BY "customerId" HAVING count(*) > 1
  ) c;

  IF drivers_over > 0 OR customers_over > 0 THEN
    RAISE EXCEPTION
      'Sprint 2 migration aborted: % driver(s) and % customer(s) already have more than one active ride. Resolve (complete or cancel) the extra rides first, then re-run. Nothing was changed.',
      drivers_over, customers_over;
  END IF;
END $$;

-- ============================================================================================
-- Eligibility history
-- ============================================================================================
CREATE TYPE "EligibilityTrigger" AS ENUM (
  'AVAILABILITY_REQUEST', 'DISPATCH_DISCOVERY', 'SCHEDULED_DISPATCH', 'RIDE_ACCEPTANCE', 'RIDE_CLOSED', 'MANUAL_CHECK'
);

CREATE TABLE "driver_eligibility_history" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "previousEligible" BOOLEAN,
    "eligible" BOOLEAN NOT NULL,
    "reasonCodes" TEXT[],
    "trigger" "EligibilityTrigger" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_eligibility_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "driver_eligibility_history_driverProfileId_createdAt_idx"
  ON "driver_eligibility_history"("driverProfileId", "createdAt");

ALTER TABLE "driver_eligibility_history"
  ADD CONSTRAINT "driver_eligibility_history_driverProfileId_fkey"
  FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================================
-- Active-ride invariants (partial unique indexes: Prisma cannot express them)
-- ============================================================================================

-- A driver is on at most one ride at a time. Mirrors ACTIVE_DRIVER_RIDE_STATUSES in ride.constant.ts.
CREATE UNIQUE INDEX "rides_driverProfileId_active_key"
  ON "rides"("driverProfileId")
  WHERE "driverProfileId" IS NOT NULL AND "status" IN ('ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'EMERGENCY');

-- A customer has at most one ride in progress or waiting for a driver. SCHEDULED rides are not
-- counted until dispatched. Mirrors ACTIVE_CUSTOMER_RIDE_STATUSES in ride.constant.ts.
CREATE UNIQUE INDEX "rides_customerId_active_key"
  ON "rides"("customerId")
  WHERE "status" IN ('REQUESTED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'EMERGENCY');
