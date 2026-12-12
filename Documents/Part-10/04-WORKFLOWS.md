# Part 10 — Workflows

Each of the nine Part 10 requirements maps to a concrete flow. The centralized `EligibilityService`
(`src/modules/driver/eligibility.service.ts`) is the single source of truth throughout; Redis only
proposes candidates and is never trusted alone.

## 0. Architecture

```text
                     ┌─────────────────────────────────────────────┐
   Driver app ─────▶ │ PATCH /profile/me { isAvailable }           │
                     │   EligibilityService.setAvailability        │
                     │     evaluateOne → observe                   │
                     └───────────────┬─────────────────────────────┘
                                     │ ELIGIBLE? yes → isAvailable + Redis availability
                                     │           no  → clear Redis + 403 DRIVER_NOT_ELIGIBLE
                                     ▼
   Customer app ───▶ │ POST /rides                                 │
                     │   LocationService.findNearbyDrivers (Redis) │
                     │   EligibilityService.filterEligible (DB)    │
                     │   DispatchEligibilityService.gateCandidates │  ← final live validation
                     │     validateDriverForDispatch (fail-closed) │
                     │   NotificationService.sendToUsers           │
                     └───────────────┬─────────────────────────────┘
                                     │ ineligible candidate → clear Redis + PRE_DISPATCH_REJECTED
                                     ▼
   Admin/Operator ─▶ │ GET .../driver-eligibility/:id[/audit]      │
                     │   current verdict + DISPATCH_RESTRICTED ...  │
                     └─────────────────────────────────────────────┘
```

## 1. Centralized eligibility source of truth

Every dispatch path asks the centralized service:

| Path | Check |
|---|---|
| Go-online | `EligibilityService.setAvailability` → `evaluateOne` + `observe` |
| Search / discovery | `EligibilityService.filterEligible` (batch `evaluate` + `observe`) |
| Ride request / scheduled | `DispatchEligibilityService.gateCandidates` (final `validateDriverForDispatch`) |
| Ride acceptance | `EligibilityService.assertEligible` (unchanged, Part 2) |

Redis is never the authority: the database read decides.

## 2. Go-online check

```text
Driver flips isAvailable = true
        │
        ▼
setAvailability → evaluateOne
        │
   ┌────┴─────────────────────────────┐
   ▼ eligible                         ▼ not eligible
mark DB isAvailable = true       capture stale Redis presence
mark Redis availability          observe() (records state, clears Redis)
                                 if a stale record existed → REDIS_INVALIDATED audit
                                 throw DriverNotEligibleError (403 + errorSources)
```

- `ELIGIBILITY_REVIEW`, `NOT_ELIGIBLE` and `TEMPORARILY_BLOCKED` are all refused.
- Going offline is always allowed and clears Redis.

## 3. Dispatch search filtering

`filterEligible` returns only `eligible && isAvailable` Drivers; ineligible Drivers are excluded
from `findNearbyDrivers` and `requestRide`. `DispatchEligibilityService.reconcileRedis` then removes
the Redis records of candidates Redis proposed but the database rejected, so a stale entry never
lingers.

## 4. Pre-delivery final validation

1. After discovery, `gateCandidates` runs a fresh `validateDriverForDispatch` per candidate
   (fail-closed: a read failure yields `NOT_ELIGIBLE`).
2. A candidate whose standing status is no longer `ELIGIBLE` (or whose `qualified` is false) is
   removed from Redis (idempotent), audited as `PRE_DISPATCH_REJECTED`, and skipped.
3. Dispatch continues to the next eligible candidate; the ride request is only sent to survivors.

```text
discoveredDriverIds
   │  for each candidate
   ▼
validateDriverForDispatch(userId, { vehicleType })
   │
   ├─ qualified ─────────────────────────▶ eligibleUserIds.push
   └─ not qualified ─▶ clearDriverDispatchState
                      └▶ PRE_DISPATCH_REJECTED (status, reasonCodes, rideId, redis)
```

## 5. Redis availability & location consistency

- `DispatchRedis.clear` (via `clearDriverDispatchState`) removes both the geo entry
  (`ZREM active_drivers`) and the availability record (`DEL dispatch:driver:available:{userId}`).
- Both operations are idempotent no-ops when the record is already absent.
- Cleanup never deletes the Driver's user/driver account or historical data — it only touches Redis.

Cleanup runs in four places: on an eligibility transition (`observe`), on a blocked go-online
(`setAvailability`), on a pre-dispatch rejection (`gateCandidates`), and when a ride close does not
resume availability (`resumeAvailabilityAfterRide`).

## 6. Reactive eligibility change handling

Part 9 already wired non-blocking recalculation hooks for every relevant change (KYC, documents,
registration, association, contract, Operator, Vehicle, assignment, account status, override). Part
10 extends `observe` so every recalculation also keeps Redis and the dispatch audit in step:

```text
observe(results)
  for each result:
    appendHistoryIfChanged
    upsert driver_eligibility cache
    if status changed:
      syncEligibilityDispatchState:
        ELIGIBLE → ineligible  ⇒ clear Redis + DISPATCH_RESTRICTED
        ineligible → ELIGIBLE  ⇒ ELIGIBILITY_RESTORED (no auto-online)
  for each not-qualified result:
    DB isAvailable = false, resumeOnlineAfterRide = false
    clear Redis (idempotent)
```

Because every Part 9 hook funnels through `observe` / `observeDriverProfiles`, the Redis sync is
triggered automatically by every upstream change. The hooks remain best-effort after commit: a
history/observation failure cannot turn a committed business action into an error response.

## 7. Eligibility restoration rules

Restoration (`→ ELIGIBLE`) only clears the restriction. It never writes `isAvailable` or a Redis
availability record. The Driver must go online through `setAvailability`, which re-runs the check. A
Driver who manually went offline stays offline.

## 8. Ongoing ride safety

An eligibility restriction only blocks **new** dispatch. It never touches an existing ride:

- `observe` flips `isAvailable = false` and clears Redis;
- it does **not** cancel `ACCEPTED` / `DRIVER_ARRIVED` / `IN_PROGRESS` / `EMERGENCY` rides;
- the ride completes or is cancelled by its own operational rules.

`resumeAvailabilityAfterRide` puts the Driver back online only if `resumeOnlineAfterRide` is true
**and** the Driver is still eligible; otherwise they stay offline.

## 9. Blocking reasons & audit logs

- The go-online block preserves the exact reason codes (legacy `reasons` + canonical `reasonCodes` /
  `canonicalReasons`) in `errorSources`.
- Admin and management users read them via the Part 9 eligibility endpoints; the Driver sees them
  via `GET /drivers/me/eligibility`.
- Every dispatch restriction, Redis invalidation, pre-dispatch rejection and restoration writes an
  append-only `driver_eligibility_audit` row with a `SYSTEM` actor.

## 10. Edge cases

| Edge case | Behaviour |
|---|---|
| Driver goes offline manually, then becomes eligible again | Stays offline; only `setAvailability(true)` puts them online. |
| Ride completes while eligibility was lost mid-ride | Ride completes; `resumeAvailabilityAfterRide` keeps the Driver offline. |
| `ELIGIBILITY_REVIEW` → `NOT_ELIGIBLE` | Both ineligible; no `ELIGIBLE` boundary crossed, so no new dispatch audit row. |
| Stale geo entry for an ineligible Driver | Removed by `observe`, blocked go-online, pre-dispatch gate and search reconcile. |
| Redis unavailable during cleanup | Cleanup is best-effort and logged; the DB verdict still blocks dispatch. |
| Two simultaneous go-online attempts | DB write is guarded; Redis availability is idempotent. |
| Driver is on an active ride when blocked | New offers stop; the active ride continues. |
| Candidate passes discovery but fails the gate | Skipped and audited; dispatch continues to the next candidate. |
| First-ever calculation is ineligible | Treated as a restriction (`previous = null`) and Redis is cleared. |

## 11. Acceptance criteria (verifiable)

| # | Criterion | Test |
|---|---|---|
| 1 | Ineligible Driver refused go-online with structured reasons | `test:dispatch-integration` 2–4 |
| 2 | Ineligible Driver excluded from search | `test:dispatch-integration` 5 |
| 3 | Pre-dispatch gate skips, cleans and audits | `test:dispatch-integration` 6 |
| 4 | ELIGIBLE → ineligible clears Redis + audits | `test:dispatch-integration` 7 |
| 5 | Restoration audits and does not auto-online | `test:dispatch-integration` 8 |
| 6 | Cleanup is idempotent and keeps DB rows | `test:dispatch-integration` 9 |
| 7 | Restriction never cancels an active ride | `test:dispatch-integration` 10 |
