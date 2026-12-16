# Part 14 - Configuration & Seed

All 10 business-decision parameters from Part 14 §17 are environment-configurable and read through
the mutable `dispatchRuntimeConfig` (`src/modules/dispatch/dispatch.config.ts`). No unapproved
business value is hardcoded in dispatch logic.

## 1. Business-decision parameters

| # | Decision | Environment variable(s) | Default / disposition |
|---|---|---|---|
| 1 | Initial/max radius and expansion | `DISPATCH_INITIAL_RADIUS_KM`, `DISPATCH_RADIUS_STEP_KM`, `DISPATCH_MAX_RADIUS_KM`, `DISPATCH_MAX_ROUNDS` | `5 km`, step `5 km`, max `15 km`, max `3` expansion rounds. Radius per round is `min(initial + step * (round - 1), max)`. |
| 2 | Offer timeout, max dispatch duration and round count | `DISPATCH_OFFER_TIMEOUT_SECONDS`, `DISPATCH_RETRY_DELAY_SECONDS`, `DISPATCH_MAX_DURATION_SECONDS`, `DISPATCH_MAX_SEARCH_ROUNDS` | Offer timeout `20 s`, retry cadence `15 s`, max duration falls back to existing `RIDE_DISPATCH_EXPIRY_MINUTES * 60` (default `300 s`), max search rounds `5`. |
| 3 | Sequential vs small-batch dispatch | `DISPATCH_OFFER_BATCH_SIZE` | `1` (sequential). Set small batch (`2..3`) only when approved. |
| 4 | Max simultaneous offers per Driver | `DISPATCH_MAX_OFFERS_PER_DRIVER` | `1`. Enforced transactionally when creating offers. |
| 5 | Location freshness threshold and reservation TTL | `DISPATCH_LOCATION_FRESHNESS_SECONDS`, `DISPATCH_RESERVATION_TTL_SECONDS`, `DISPATCH_RESERVATION_GRACE_SECONDS` | Freshness `120 s`; reservation TTL defaults to offer timeout + `5 s` grace. |
| 6 | Distance vs ETA ranking | `DISPATCH_RANKING_MODE` | `DISTANCE` (pickup distance first, deterministic tie-break by `driverProfileId`). `DISTANCE_ETA` optionally adds reliable ETA as a secondary factor. |
| 7 | Allowed automatic reassignment cases | `DISPATCH_AUTO_REASSIGN_CASES` | Empty by default = explicit Admin/Dispatch reassignment only. Optional supported value: `DRIVER_CANCELLATION` (a Driver cancellation before pickup releases the assignment and starts a new dispatch round). |
| 8 | Redis/Socket outage fallback | `DISPATCH_REDIS_FAILURE_MODE`, `DISPATCH_PUSH_FALLBACK_ENABLED` | Redis outage is fail-closed (`FAIL_CLOSED`), retried safely without unsafe assignment; a Socket delivery failure leaves the durable offer retrievable/expirable. Push fallback is disabled unless explicitly enabled. |
| 9 | Offer disclosure and push fallback | `DISPATCH_OFFER_DISCLOSURE`, `DISPATCH_PUSH_FALLBACK_ENABLED` | `MINIMAL` exposes pickup/dropoff/vehicle/fare snapshot only; `STANDARD` adds place references/metadata. Customer identity, contact and instructions are never exposed in an offer. Push fallback default `false`. |
| 10 | Persistent `DriverReservation` table | `DISPATCH_PERSISTENT_RESERVATIONS_ENABLED` | `false` / table intentionally omitted: durable `RideOffer.expiresAt` + status + database constraints + Redis TTL mirror provide recovery. Key is reserved and documented; enabling the optional table requires an explicit schema change. |

## 2. Operational settings

| Variable | Default | Purpose |
|---|---|---|
| `DISPATCH_MAINTENANCE_INTERVAL_SECONDS` | `15` | Dispatch maintenance worker schedule (offer expiry/stuck sessions/availability cleanup/eligibility reconciliation). |
| `DISPATCH_STUCK_SESSION_GRACE_SECONDS` | `60` | Lease/updatedAt grace before a stuck active session is reconciled. |
| `DISPATCH_OUTBOX_MAX_ATTEMPTS` | `3` | Dispatch outbox attempts before `FAILED` requeue cooldown. |
| `DISPATCH_OUTBOX_RETRY_BASE_MS` | `30000` | Exponential backoff base for dispatch outbox. |
| `DISPATCH_OUTBOX_RETRY_MAX_MS` | `900000` | Exponential backoff cap. |
| `DISPATCH_OUTBOX_FAILED_REQUEUE_MS` | `1800000` | Cooldown before `FAILED` rows are requeued. |

## 3. Redis keys and defaults

Existing Part 10 conventions are reused (`active_drivers` GEO set, `dispatch:driver:available:{id}`,
`dispatch:driver:heartbeat:{id}`); Part 14 adds:

| Logical key | Redis key | Purpose |
|---|---|---|
| Driver location | `driver:location:{driverUserId}` | Timestamped lat/lng with freshness TTL |
| Active ride marker | `driver:active-ride:{driverUserId}` | Fast discovery exclusion marker |
| Ride session | `dispatch:ride:{rideId}` | Session/reservation TTL mirror |
| Offer | `dispatch:offer:{offerId}` | Offer/reservation TTL mirror |
| Driver offers | `dispatch:driver-offer:{driverProfileId}` | Per-driver offer set |
| Orchestration lock | `dispatch:lock:{rideId}` | Best-effort Redis lock only; assignment safety remains in PostgreSQL |

Redis is never final assignment/eligibility authority. Redis outage clears fail safely and the
maintenance worker retries bounded rounds until max dispatch duration.

## 4. Durable outbox transports

`src/modules/dispatch/dispatch.outbox.runtime.ts` registers transports in server and worker
bootstraps:

- Part 13 `RideEventOutbox` transport invokes the idempotent Part 14 consumer
  (`consumeRideDomainEvent`) using `DomainEventInbox` duplicate protection.
- Part 14 `DispatchEventOutbox` transport publishes to Redis stream `deligo:dispatch-events`; a
  failed `XADD` throws and keeps the row retryable (`PENDING`/`FAILED`), never falsely `PUBLISHED`.

Missing transports keep rows retryable with an explanatory `lastError`; `FAILED` rows are requeued
after cooldown.

## 5. Seed / fixtures

The development seed's approved Operator, drivers, vehicles and pricing rules are sufficient for
manual Postman testing after a Driver updates location via `PATCH /api/v1/rides/location` or the
Part 14 Postman fixture script. No Part 14-specific seed data is required.
