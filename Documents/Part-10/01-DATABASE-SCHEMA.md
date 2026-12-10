# Part 10 — Database Schema

**Module:** Dispatch Integration
**New tables:** none
**Existing enum extended:** `DriverEligibilityAuditAction` (four new values)
**Migrations:** `20261211090000_part10_dispatch_eligibility_integration`

---

## 1. What changed

Part 10 adds no new tables and no new columns. The dispatch integration reuses the Part 9
append-only audit table (`driver_eligibility_audit`) and the Redis key space, and reads the
centralized eligibility verdict from the existing `DriverEligibility` / `DriverEligibilityHistory`
tables.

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

- `DISPATCH_RESTRICTED` / `ELIGIBILITY_RESTORED`: `previousStatus`, `status`, `reasonCodes`,
  `trigger`, `calculatedAt`, and (for restriction) `redis.locationRemoved` / `redis.availabilityRemoved`.
- `PRE_DISPATCH_REJECTED`: `status`, `reasonCodes`, `rideId`, `error`, `redis.*`.
- `REDIS_INVALIDATED`: `status`, `reasonCodes`, `trigger`.

`driver_eligibility_history` remains the standing-state change log and is untouched by the dispatch
integration; `driver_eligibility_audit` now additionally records these dispatch events.

## 4. Redis keys

Redis holds the dispatch-relevant transient state (no database rows):

| Key | Type | Purpose |
|---|---|---|
| `active_drivers` | geo set | Location/dispatch lookup; members are Driver user ids. |
| `dispatch:driver:available:{userId}` | string (`EX` 300s) | Explicit availability record, written on go-online, removed on offline/ineligible. |

Removal of both keys is idempotent (`ZREM`/`DEL` are no-ops when the member/key is absent), so
cleanup can run repeatedly and is safe to call for a Driver who is already absent.
