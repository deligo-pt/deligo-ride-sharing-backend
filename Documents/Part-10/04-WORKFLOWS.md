# Part 10 — Workflows

Each of the nine Part 10 requirements maps to a concrete flow below. The centralized
`EligibilityService` (`src/modules/driver/eligibility.service.ts`) is the single source of truth
throughout; Redis only proposes candidates and is never trusted alone.

## 1. Centralized eligibility source of truth

Every dispatch path asks the centralized service:

| Path | Check |
|---|---|
| Go-online | `EligibilityService.setAvailability` → `evaluateOne` + `observe` |
| Search / discovery | `EligibilityService.filterEligible` (batch `evaluate` + `observe`) |
| Ride request / scheduled | `DispatchEligibilityService.gateCandidates` (final `validateDriverForDispatch`) |
| Ride acceptance | `EligibilityService.assertEligible` (unchanged, already in Part 2) |

Redis is never the authority: the database read decides.

## 2. Go-online check

1. Driver flips `isAvailable` via `PATCH /profile/me`.
2. `setAvailability` evaluates the Driver.
3. `ELIGIBLE` → mark DB `isAvailable`, write the Redis availability record.
4. `NOT_ELIGIBLE` / `TEMPORARILY_BLOCKED` / `ELIGIBILITY_REVIEW` → clear Redis (idempotent), audit
   `REDIS_INVALIDATED` if a stale record existed, then throw `DriverNotEligibleError` carrying the
   structured blocking reasons.

Going offline is always allowed and clears Redis.

## 3. Dispatch search filtering

`filterEligible` returns only `eligible && isAvailable` Drivers; ineligible Drivers are excluded
from `findNearbyDrivers` and `requestRide`. `DispatchEligibilityService.reconcileRedis` then removes
the Redis records of candidates Redis proposed but the database rejected, so a stale entry never
lingers.

## 4. Pre-delivery final validation

1. After discovery, `gateCandidates` runs a fresh `validateDriverForDispatch` per candidate
   (fail-closed: a read failure yields `NOT_ELIGIBLE`).
2. A candidate whose standing status is no longer `ELIGIBLE` is removed from Redis (idempotent),
   audited as `PRE_DISPATCH_REJECTED`, and skipped.
3. Dispatch continues to the next eligible candidate; the ride request is only sent to the survivors.

## 5. Redis availability & location consistency

- `DispatchRedis.clear` (via `clearDriverDispatchState`) removes both the geo entry (`ZREM
  active_drivers`) and the availability record (`DEL dispatch:driver:available:{userId}`).
- Both operations are idempotent no-ops when the record is already absent.
- Cleanup never deletes the Driver's user/driver account or historical location records in the
  database — it only touches Redis.

Cleanup runs in three places: on an eligibility transition (`observe`), on a blocked go-online
(`setAvailability`), and on a pre-dispatch rejection (`gateCandidates`).

## 6. Reactive eligibility change handling

Part 9 already wired non-blocking recalculation hooks for every relevant change (KYC, documents,
registration, association, Operator, Vehicle, assignment, account status, override). Part 10 extends
`observe` so every recalculation also keeps Redis and the dispatch audit in step:

- On `ELIGIBLE →` non-dispatchable: clear Redis + `DISPATCH_RESTRICTED`.
- On `→ ELIGIBLE`: `ELIGIBILITY_RESTORED`.

The same hooks therefore automatically trigger Redis sync, because every hook funnels through
`observe` / `observeDriverProfiles`.

## 7. Eligibility restoration rules

Restoration (`→ ELIGIBLE`) only clears the restriction. It never writes `isAvailable` or a Redis
availability record. The Driver must go online through `setAvailability`, which re-runs the check.
A Driver who manually went offline stays offline.

## 8. Ongoing ride safety

An eligibility restriction only blocks **new** dispatch. It never touches an existing ride:
`observe` flips `isAvailable=false` and clears Redis, but does not cancel `ACCEPTED` /
`DRIVER_ARRIVED` / `IN_PROGRESS` / `EMERGENCY` rides. The ride completes or is cancelled by its own
operational rules.

## 9. Blocking reasons & audit logs

- The go-online block preserves the exact reason codes (legacy `reasons` + canonical `reasonCodes` /
  `canonicalReasons`).
- Admin and management users read them via the Part 9 eligibility endpoints; the Driver sees them
  via `GET /drivers/me/eligibility`.
- Every dispatch restriction, Redis invalidation, pre-dispatch rejection and restoration writes an
  append-only `driver_eligibility_audit` row with a `SYSTEM` actor.
