# Part 10 — Dispatch Integration Workflow

> **Continued by Part 13:** driver assignment, reassignment, no-driver-found/expired and the ride
> lifecycle that starts with a dispatch offer are documented in
> [13 - Ride Management](./13-part-13-ride-management-workflow.md).
>
> Derived from `src/modules/dispatch/*`, `src/modules/driver/eligibility.service.ts`,
> `src/modules/ride/ride.service.ts`, `src/queues/ride.processor.ts`, and `src/utils/redis.ts`.

## Purpose & Scope

Integrate the centralized Driver Eligibility service (Part 9) into the ride dispatch system so that
only eligible Drivers are considered for, and receive, new ride requests. Redis availability/location
records are kept consistent with the Driver's standing eligibility, and stale records can never make
an ineligible Driver dispatchable.

## Actors & Roles

| Actor | Role |
|---|---|
| `DRIVER` | Goes online/offline, streams location, accepts rides. |
| `CUSTOMER` | Searches and requests rides. |
| `SYSTEM` | Discovery, pre-dispatch gate, Redis sync, audit. |
| `ADMIN` / `TVDE_OPERATOR` / `FLEET_MANAGER` | Read the restriction verdict + dispatch audit. |

## Dispatchable Boundary

| Canonical status | Dispatchable? | Go-online? |
|---|---|---|
| `ELIGIBLE` | ✅ | ✅ |
| `ELIGIBILITY_REVIEW` | ❌ | ❌ |
| `NOT_ELIGIBLE` | ❌ | ❌ |
| `TEMPORARILY_BLOCKED` | ❌ | ❌ |

Redis is never the authority — the database read decides.

## Step-by-Step Flow

### Go-online (`PATCH /profile/me { isAvailable }`)

```
setAvailability(true) → evaluateOne
  ├ ELIGIBLE   → DB isAvailable=true + mark Redis availability
  └ ineligible → capture stale Redis, observe() clears it, REDIS_INVALIDATED audit, throw 403
setAvailability(false) → always allowed, DB offline + clear Redis (idempotent)
```

### Search / discovery (`POST /rides/search`)

```
LocationService.findNearbyDrivers (Redis) → filterEligible (DB: eligible && isAvailable)
  → observe → reconcileRedis (clear stale Redis candidates Redis proposed but DB rejected)
```

### Ride request (`POST /rides/request` and scheduled dispatch)

```
filterEligible (discovery) → gateCandidates (final live validation)
  for each candidate: validateDriverForDispatch (fail-closed → NOT_ELIGIBLE on any error)
    ├ qualified → eligible
    └ not qualified → clearDriverDispatchState + PRE_DISPATCH_REJECTED audit → skip
send ride request only to survivors
```

### Ride acceptance (`PATCH /rides/:id/accept`)

```
assertEligible (fresh evaluateOne) → throws DriverNotEligibleError with structured reasons
```

## Eligibility-Change Handling

On any relevant status/compliance change (account, document, operator, association, contract,
vehicle, assignment, override), the module fires `observe*`, which:

```
observe(results)
  appendHistoryIfChanged → upsert DriverEligibility
  if status changed → syncEligibilityDispatchState:
    ELIGIBLE → non-dispatchable ⇒ clear Redis + DISPATCH_RESTRICTED
    non-dispatchable → ELIGIBLE ⇒ ELIGIBILITY_RESTORED (autoOnline: false)
  for each not-qualified result → DB isAvailable=false + resumeOnlineAfterRide=false + clear Redis
```

## Side Effects / Hooks / Redis & Audit

- **Redis keys:** `active_drivers` (geo) and `dispatch:driver:available:{userId}`; both removed
  idempotently by `DispatchRedis.clear`.
- **Audit actions:** `DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`,
  `ELIGIBILITY_RESTORED` (all `actorRole = SYSTEM`).

## Failure & Edge-Case Handling

- Redis cleanup is idempotent (`ZREM`/`DEL` are no-ops when absent) and never touches the database or
  an active ride.
- Blocking new dispatch never cancels an ongoing ride; `resumeAvailabilityAfterRide` re-checks
  eligibility at ride close and only resumes when `resumeOnlineAfterRide` is still true.
- Restoration to `ELIGIBLE` never auto-onlines the Driver — they must go online through the normal
  flow.
- A stale Redis entry for an ineligible Driver is cleared on discovery, blocked go-online,
  pre-dispatch rejection, and every eligibility transition.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| PATCH | `/api/v1/profile/me` (`isAvailable`) | DRIVER |
| POST | `/api/v1/rides/search`, `/rides/request`, `/rides/estimate` | CUSTOMER |
| PATCH | `/api/v1/rides/:id/accept`, `/rides/:id/status` | DRIVER |
| GET | `/api/v1/admin/driver-eligibility/:id`, `/admin/driver-eligibility/:id/audit` | ADMIN |
| GET | `/api/v1/operator/driver-eligibility/:id`, `/:id/audit` | TVDE_OPERATOR, FLEET_MANAGER |
