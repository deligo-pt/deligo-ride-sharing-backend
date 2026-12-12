# Part 10 — API Endpoints

Part 10 adds **no new HTTP endpoints** and no new route. The dispatch integration is internal
enforcement that runs inside existing endpoints. This page documents where the new behaviour is
observable and which existing routes now reflect it.

All responses use the shared envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility retrieved successfully",
  "data": {}
}
```

---

## 1. Go-online / availability

### `PATCH /api/v1/profile/me` — Driver

```json
{ "isAvailable": true }
```

- `ELIGIBLE` → `200`; the Driver goes online and the Redis availability record is written.
- `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED` or `ELIGIBILITY_REVIEW` → `403 DRIVER_NOT_ELIGIBLE` with
  structured reasons in `errorSources`:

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

### `POST /api/v1/rides` — Customer

The customer does not see the internal gate. The response still returns
`data.dispatchedDriverIds`, but that list only contains Drivers who passed **both** the discovery
filter and the final live validation.

```json
{
  "data": {
    "ride": { "id": "r1...", "status": "REQUESTED" },
    "scheduled": false,
    "dispatchedDriverIds": ["u9..."]
  }
}
```

A candidate who became ineligible between discovery and send is skipped (and audited); the ride is
still dispatched to the remaining eligible candidates, or to none.

### Scheduled rides

`processScheduledRide` runs the same gate before sending the request. No HTTP surface changes.

## 3. Eligibility status — Driver

### `GET /api/v1/drivers/me/eligibility`

Unchanged route. Returns `status`, `reasonCodes`, `canonicalReasons`, `reasons`, `warnings` and
`appliedOverrides` — the exact blocking reasons preserved by the go-online and dispatch paths.

## 4. Dispatch restriction visibility — Admin / Operator

### `GET /api/v1/admin/driver-eligibility/:driverProfileId/audit`

### `GET /api/v1/operator/driver-eligibility/:driverProfileId/audit`

Unchanged routes; the `action` filter now also accepts the four Part 10 actions:

- `DISPATCH_RESTRICTED`
- `REDIS_INVALIDATED`
- `PRE_DISPATCH_REJECTED`
- `ELIGIBILITY_RESTORED`

```json
{
  "data": {
    "driverProfileId": "d1...",
    "driverUserId": "u1...",
    "audit": [
      {
        "id": "au1...",
        "action": "DISPATCH_RESTRICTED",
        "actorId": null,
        "actor": null,
        "actorRole": "SYSTEM",
        "reason": "Driver eligibility changed from ELIGIBLE to TEMPORARILY_BLOCKED",
        "metadata": {
          "previousStatus": "ELIGIBLE",
          "status": "TEMPORARILY_BLOCKED",
          "reasonCodes": ["COMPLIANCE_RESTRICTION_ACTIVE"],
          "trigger": "OVERRIDE_CHANGE",
          "redis": { "locationRemoved": true, "availabilityRemoved": true }
        },
        "createdAt": "2026-12-11T09:00:00.000Z"
      }
    ],
    "total": 1
  },
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 }
}
```

The detail endpoints (`GET .../:driverProfileId`) also return the current `eligibility.status` so a
restriction is visible without opening the audit tab.

## 5. Status codes

| Status | Meaning |
|---|---|
| `200` | Go-offline, eligibility read, audit read |
| `403` | `DRIVER_NOT_ELIGIBLE` — go-online blocked with structured reasons |
| `404` | Driver outside the Operator scope |
| `422` | Invalid `isAvailable` payload (existing profile validation) |
| `429` | Rate limited |

## 6. Route count

Part 10 registers **zero** new routes. The mounted endpoint total is unchanged, so the frontend
guide's endpoint-coverage audit (222 registered entries) remains accurate.
