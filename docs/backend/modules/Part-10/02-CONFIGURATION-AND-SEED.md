# Part 10 — Configuration & Seed

## 1. No new environment variables

Part 10 introduces no new configuration flags and requires no seed changes. It reuses the existing
dispatch policy (`config.dispatch.*`) and the centralized `EligibilityService` snapshot.

## 2. Redis keys and TTLs

Defined in `src/utils/redis.ts` and `src/modules/dispatch/dispatch.constant.ts`:

| Constant | Value |
|---|---|
| location/dispatch geo set | `active_drivers` |
| availability record prefix | `dispatch:driver:available` |
| availability TTL | `300` seconds (5 minutes) |
| geo-set TTL (refreshed on location update) | `300` seconds (5 minutes) |

The availability TTL matches the geo set's existing 5-minute TTL. A live Driver refreshes both via
location updates and the go-online flow.

### Redis helper surface

`src/utils/redis.ts` exposes:

| Helper | Purpose |
|---|---|
| `LocationService.updateDriverLocation` | `GEOADD` + refresh TTL |
| `LocationService.findNearbyDrivers` | `GEOSEARCH` |
| `LocationService.removeDriver` | `ZREM` (idempotent) |
| `LocationService.hasDriver` | `ZSCORE` presence check |
| `DriverAvailabilityService.markAvailable` / `removeAvailability` / `isAvailable` | explicit availability record |
| `DispatchRedis.clear` | removes both records, returns what was removed |

## 3. Status boundary

`src/modules/dispatch/dispatch.constant.ts` defines the dispatchable boundary shared by every
enforcement point:

```ts
NON_DISPATCHABLE_STATUSES = ['NOT_ELIGIBLE', 'TEMPORARILY_BLOCKED', 'ELIGIBILITY_REVIEW'];
```

- `isRestrictionTransition(previous, next)` — previous `ELIGIBLE` (or `null`) and next
  non-dispatchable.
- `isRestorationTransition(previous, next)` — next `ELIGIBLE` and previous non-dispatchable.

These pure helpers are the single source for the reactive transition detection used by
`EligibilityService.observe`.

## 4. No seed change

The `throwaway` development seed (`prisma/seed.dev.ts`) is unchanged. The dispatch integration
suite and Postman runner create their own fixtures and clean up after themselves, exactly like
Parts 8 and 9.

## 5. Runtime prerequisites

- Local PostgreSQL migrated with all Part 10 migrations.
- Local Redis (OTP, sessions, rate limiting and the dispatch geo/availability keys).
- A fresh `npm run seed:dev` for the Postman runner (it needs the seeded Operator owner and Admin).

No Part 10-specific environment toggle is required. Dispatch behaviour is controlled by the
Driver/Operator/Vehicle/document data itself, evaluated by the centralized engine.
