# Part 13 - Configuration & Seed

## 1. Environment

| Variable | Default | Purpose |
|---|---|---|
| `RIDE_IDEMPOTENCY_RETENTION_HOURS` | `24` | How long a creation idempotency record is honoured. |
| `RIDE_SERVICE_AREA_ENFORCED` | `false` | Require the pickup to fall inside an active `Zone` polygon. |
| `RIDE_SUPPORTED_SERVICE_AREAS` | empty | Comma-separated allow-list for the optional `serviceArea` request field. |
| `RIDE_REQUIRE_PAYMENT_METHOD` | `false` | Require a payment method or method reference before creation. |
| `RIDE_DRIVER_ARRIVAL_RADIUS_KM` | `0.2` | Approved pickup radius for Driver arrival confirmation (200 m). |
| `RIDE_REQUIRE_ARRIVAL_LOCATION` | `true` | Reject arrival when neither submitted coordinates nor the last recorded Driver location are available. |
| `RIDE_DISPATCH_EXPIRY_MINUTES` | `5` | A SEARCHING ride older than this is closed by the minute-level maintenance sweep. |

`src/config/index.ts` exposes these under `config.ride`; business code reads the mutable
`rideRuntimeConfig` (`src/modules/ride/ride.config.ts`) so tests and future admin policy changes do
not require a restart.

## 1.1 Background maintenance

`src/queues/ride-maintenance.worker.ts` runs every minute (BullMQ scheduler id
`ride-maintenance-schedule`). It:

1. delegates stale `SEARCHING` finalization to the single Part 14 dispatch exhaustion authority
   (`finalizeStaleDispatchSearches`): zero offers becomes `NO_DRIVER_FOUND`, offers-but-no-acceptance
   becomes `EXPIRED`, both through Part 13's centralized `markNoDriverFound` / `markExpired` with
   history, outbox and notification;
2. calls `requeueFailedRideEvents()` to return cooled-down `FAILED` outbox rows to `PENDING` after
   the retry limit, then `flushPendingRideEvents()` to retry retryable `PENDING`/`FAILED` events with
   multi-worker claim leases (see Part 14 docs for `dispatch-maintenance` jobs).

## 2. Fixed policy values

| Constant | Value | Where |
|---|---|---|
| Minimum trip distance | 50 m | `MIN_TRIP_DISTANCE_METERS` |
| Passenger capacity | Motorcycle 1, Micro 3, Hatchback 4, Sedan 4, SUV 6, PickupTruck 5 | `VEHICLE_PASSENGER_CAPACITY` |
| Hard passenger maximum | 8 | `MAX_PASSENGERS` |
| Nearby driver radius | 5 km | `NEARBY_DRIVER_RADIUS_KM` |
| Fare match tolerance | 0.01 + epsilon | `FARE_MATCH_TOLERANCE` |
| Final distance hard cap | 1,000 km | `MAX_FINAL_DISTANCE_KM` |
| Final duration hard cap | 1,440 min | `MAX_FINAL_DURATION_MINUTES` |
| Final distance/duration deviation | `max(3x estimate, estimate + 10 km / 30 min)` | `MAX_FINAL_*_DEVIATION_FACTOR`, `FINAL_*_GRACE_*` |
| Final tolls / waiting caps | EUR 200 / 180 min | `MAX_FINAL_TOLLS`, `MAX_FINAL_WAITING_MINUTES` |
| Outbox attempts / backoff / requeue | 3 attempts, 30 s exponential (max 15 min), 30 min requeue | `RIDE_OUTBOX_*` |

## 3. Seed

`npm run seed:dev` provides:

- Pricing rules per `VehicleType`.
- Lisbon surcharge zones.
- `WELCOME20`.
- `driver.ready@deligo.test` with an approved Operator, association, approved vehicle and documents.
- `operator.approved@deligo.test`, `fleet.manager@deligo.test`, `admin@deligo.test`,
  `superadmin@deligo.test` and `customer@deligo.test`.

A ride request needs an authenticated customer with a `CustomerProfile`; the customer OTP flow
creates it. A Driver must be online and eligible before they can accept a dispatch offer.

## 4. Migration / rollback

The Part 13 migrations are forward-only and additive. They add enum values instead of rebuilding the
type (PostgreSQL cannot drop enum values safely), backfills `rideReference` for existing rows,
copies the live Driver-Vehicle snapshot onto existing rides, creates the new tables/indexes and
recreates the two active-ride partial indexes with the canonical statuses. The offer-withdrawal
migration adds `RideOfferStatus`, `ride_offers.status` (default `ACTIVE` so existing offers stay
live) and `ride_offers.withdrawnAt`.

Rollback is intentionally not automated: dropping the new tables would destroy ride history. A
controlled rollback must restore the previous application version and leave the additive schema in
place, or take a verified database backup before any destructive change.

## 5. Test environment

All Part 13 database tests require:

- `NODE_ENV=development`
- `DATABASE_URL` pointing to a local database whose name starts with `throwaway`
- local `REDIS_URL`

The guard in `scripts/helpers/local-only-env.ts` refuses anything else.

## Platform settings (M3)

The `RIDE_*`, `DISPATCH_*`, `ALLOW_DRIVER_INITIATED_ASSOCIATION`, `ASSOCIATION_*` and `REQUIRE_*_FOR_DISPATCH`
variables are only the **initial values** of the settings in `system_settings`. The first start copies them;
after that the database row is authoritative and changing the variable has no effect (ADR-012). Keys, bounds
and visibility are in `src/modules/settings/setting.definitions.ts`.

`RIDE_ALLOW_CUSTOMER_CANCEL_IN_PROGRESS` was removed (ADR-015). Worker settings (`DISPATCH_OUTBOX_*`,
`DISPATCH_MAINTENANCE_INTERVAL_SECONDS`, `DISPATCH_REDIS_FAILURE_MODE`) and `LOCAL_TEST_BYPASS_OPERATOR_RULES`
are still read from the environment.
