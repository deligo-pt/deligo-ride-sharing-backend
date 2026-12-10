# Part 10 — API Endpoints

Part 10 adds **no new HTTP endpoints**. The dispatch integration is internal enforcement that runs
inside existing endpoints. This page documents where the new behavior is observable.

## 1. Go-online / availability

`PATCH /profile/me` with `{ "isAvailable": true }` (existing Driver profile update).

- An `ELIGIBLE` Driver goes online, and the Redis availability record is written.
- A `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED` or `ELIGIBILITY_REVIEW` Driver is refused with
  `403 DRIVER_NOT_ELIGIBLE` and structured reasons in `errorSources`:

```json
{
  "success": false,
  "statusCode": 403,
  "message": "You are not eligible to take rides right now.",
  "code": "DRIVER_NOT_ELIGIBLE",
  "errorSources": [
    { "path": "OPERATOR_SUSPENDED", "message": "Operator is suspended" }
  ]
}
```

`{ "isAvailable": false }` always succeeds and removes the Driver's Redis availability/location
records.

## 2. Dispatch / ride request

`POST /rides` (existing). The search filter excludes ineligible Drivers, and a final live validation
runs immediately before the `RIDE_REQUEST` notification is sent. A candidate who became ineligible
in between is skipped, cleaned from Redis and audited; the ride is still dispatched to the remaining
eligible candidates (or none).

Scheduled rides go through the same gate in `processScheduledRide`.

## 3. Eligibility status (Driver)

`GET /drivers/me/eligibility` (existing). Already returns `status`, `reasonCodes`, `canonicalReasons`
and `appliedOverrides`; these are the exact blocking reasons preserved by the go-online and dispatch
paths.

## 4. Eligibility audit (Admin / Operator)

`GET /admin/driver-eligibility/:driverProfileId/audit` (and the Operator equivalent) now returns the
four new audit actions in addition to the Part 9 ones:

- `DISPATCH_RESTRICTED`
- `REDIS_INVALIDATED`
- `PRE_DISPATCH_REJECTED`
- `ELIGIBILITY_RESTORED`

Filter with `?action=DISPATCH_RESTRICTED` etc. The `action` filter already accepts the full
`DriverEligibilityAuditAction` enum.

## 5. Status codes

| Status | Meaning |
|---|---|
| `200` | Go-offline, eligibility read, audit read |
| `403` | `DRIVER_NOT_ELIGIBLE` — go-online blocked with structured reasons |
| `422` | Invalid `isAvailable` payload (existing profile validation) |
