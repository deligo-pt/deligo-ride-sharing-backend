# Part 10 — Validation Rules

Part 10 validates the go-online request, the dispatch candidate list and the Redis cleanup. It does
not change any request-body schema; the only body field involved is the existing
`PATCH /profile/me { isAvailable }`.

## 1. Availability request

### `PATCH /api/v1/profile/me`

| Field | Rule |
|---|---|
| `isAvailable` | boolean (existing profile validation) |

Business rule on `isAvailable: true`:

| Requirement | Rule |
|---|---|
| Driver profile exists | otherwise the call is a no-op / `404` per profile route |
| Eligibility | `eligible = true`; otherwise `403 DRIVER_NOT_ELIGIBLE` |
| Active ride | an active ride keeps the Driver offline (guarded write) |
| Stale Redis | removed idempotently before the refusal is returned |

`isAvailable: false` is always allowed.

## 2. Dispatch candidate validation

A Driver is a candidate only if, at evaluation time:

| Requirement | Rule |
|---|---|
| Account | role `DRIVER`, `ACTIVE`, not deleted |
| Eligibility | `eligible = true` for the ride's `vehicleType` |
| Availability | `isAvailable = true` |
| No active ride | no `ACCEPTED`/`DRIVER_ARRIVED`/`IN_PROGRESS`/`EMERGENCY` ride |
| Vehicle type | the assigned Vehicle matches the requested type |
| Association/Operator/Vehicle/documents | all centralized checks pass |

Redis is only a pre-filter. `filterEligible` re-evaluates every candidate from the database.

## 3. Pre-dispatch final validation

`gateCandidates` runs `validateDriverForDispatch` per candidate:

| Condition | Result |
|---|---|
| `qualified = true` | candidate receives the request |
| `qualified = false` (ineligible) | skipped, Redis cleared, `PRE_DISPATCH_REJECTED` audit |
| data unreadable | `NOT_ELIGIBLE` + `ELIGIBILITY_DATA_UNAVAILABLE` (fail-closed), skipped |

`qualified` ignores context-only reasons (an active ride, a vehicle type mismatch) that the
discovery filter already handled, so the gate does not double-count them.

## 4. Redis cleanup validation

| Rule | Detail |
|---|---|
| Idempotent | `ZREM`/`DEL` are no-ops when the member/key is absent |
| Redis-only | never touches `users`, `driver_profiles`, rides or history |
| Both keys | geo entry `active_drivers` and availability `dispatch:driver:available:{userId}` |
| Best-effort | a Redis failure is logged, never thrown to the caller |
| Safe for absent Drivers | calling it for an unknown id is a no-op |

## 5. Transition validation

`isRestrictionTransition` / `isRestorationTransition` (pure):

| Previous | Next | Transition |
|---|---|---|
| `null` | non-dispatchable | restriction |
| `ELIGIBLE` | non-dispatchable | restriction |
| non-dispatchable | `ELIGIBLE` | restoration |
| non-dispatchable | different non-dispatchable | none |
| same | same | none |

## 6. Database checks

Part 10 adds no new database constraint. It relies on the Part 9 append-only audit table and the
existing eligibility history `seq` chain. The only schema addition is four enum values (see
[01 — Database Schema](./01-DATABASE-SCHEMA.md)).
