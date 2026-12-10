# Part 10 — Database Schema

**Module:** Dispatch Integration
**New tables:** none
**Existing enum extended:** `DriverEligibilityAuditAction` (four new values)
**Migrations:** `20261211090000_part10_dispatch_eligibility_integration`

---

## 1. What changed

Part 10 adds no new tables and no new columns. The dispatch integration reuses the Part 9
append-only audit table (`driver_eligibility_audit`), the Redis key space, and reads the centralized
eligibility verdict from the existing `DriverEligibility` / `DriverEligibilityHistory` tables.

The only schema change is four new `DriverEligibilityAuditAction` values:

| Value | Written when |
|---|---|
| `DISPATCH_RESTRICTED` | Standing eligibility moved from `ELIGIBLE` (or unknown) to `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED` or `ELIGIBILITY_REVIEW`; Redis availability/location removed. |
| `REDIS_INVALIDATED` | Redis availability/location records were removed standalone — a blocked go-online attempt that found a stale Redis record. |
| `PRE_DISPATCH_REJECTED` | A candidate failed the final live eligibility validation immediately before a ride request was sent. |
| `ELIGIBILITY_RESTORED` | Standing eligibility moved back to `ELIGIBLE`. The Driver is NOT auto-onlined. |

## 2. Migration

`20261211090000_part10_dispatch_eligibility_integration`:

```sql
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'DISPATCH_RESTRICTED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'REDIS_INVALIDATED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'PRE_DISPATCH_REJECTED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'ELIGIBILITY_RESTORED';
```

Additive and forward-only. No existing enum value, column, table or row is changed.

## 3. Audit rows

All four actions are written with `actorRole = 'SYSTEM'` (dispatch integration is a system-driven
event, not a management action). The `metadata` column carries:

| Action | `metadata` keys |
|---|---|
| `DISPATCH_RESTRICTED` | `previousStatus`, `status`, `reasonCodes`, `trigger`, `calculatedAt`, `redis.locationRemoved`, `redis.availabilityRemoved` |
| `REDIS_INVALIDATED` | `status`, `reasonCodes`, `trigger` |
| `PRE_DISPATCH_REJECTED` | `status`, `reasonCodes`, `rideId`, `error`, `redis.locationRemoved`, `redis.availabilityRemoved` |
| `ELIGIBILITY_RESTORED` | `previousStatus`, `status`, `trigger`, `calculatedAt`, `autoOnline: false` |

`driver_eligibility_history` remains the standing-state change log and is untouched by the dispatch
integration; `driver_eligibility_audit` now additionally records these dispatch events. Both tables
stay append-only: the API never updates or deletes them.

### History vs audit

| Table | Answers |
|---|---|
| `driver_eligibility_history` | "What did the eligibility verdict become, and why?" |
| `driver_eligibility_audit` | "Who asked for a management action / what dispatch action happened?" |

A restriction writes one history row (state change) and one `DISPATCH_RESTRICTED` audit row
(dispatch action). A repeated check with the same state writes neither.

## 4. Redis key space

Redis holds the dispatch-relevant transient state (no database rows):

| Key | Type | TTL | Purpose |
|---|---|---|---|
| `active_drivers` | geo set (ZSET) | 300s | Location/dispatch lookup; members are Driver user ids. |
| `dispatch:driver:available:{userId}` | string `'1'` | 300s | Explicit availability record, written on go-online, removed on offline/ineligible. |

Both keys are removed together by `DispatchRedis.clear`. Removal is idempotent: `ZREM`/`DEL` are
no-ops when the member/key is absent.

## 5. Status transition table (dispatch view)

The stored `driver_eligibility.status` drives the transition detection in `observe`:

| Previous | Next | Redis + audit action |
|---|---|---|
| `ELIGIBLE` | `NOT_ELIGIBLE` / `TEMPORARILY_BLOCKED` / `ELIGIBILITY_REVIEW` | clear Redis + `DISPATCH_RESTRICTED` |
| `null` (first calculation) | non-dispatchable | clear Redis + `DISPATCH_RESTRICTED` |
| non-dispatchable | `ELIGIBLE` | `ELIGIBILITY_RESTORED` (no auto-online) |
| same | same | nothing |
| `ELIGIBILITY_REVIEW` | `NOT_ELIGIBLE` (both ineligible) | nothing (no `ELIGIBLE` boundary crossed) |

## 6. No data rewrite

Part 10 never deletes or rewrites:

- the `users` row;
- the `driver_profiles` row (including its `currentLatitude` / `currentLongitude`);
- an active `ride` row.

Location itself is transient (Redis geo set plus the profile's current coordinates); there is no
location-history table to delete. Redis cleanup only touches the two transient keys above.
