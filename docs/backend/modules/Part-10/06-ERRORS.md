# Part 10 — Errors

All errors use the shared envelope (see Part 9). Part 10 adds no new HTTP error code: the go-online
block reuses the Part 2 `DriverNotEligibleError`.

## 1. Go-online block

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

`errorSources` lists every blocking reason as `{ path: <reason code>, message }`. The same reason
codes appear in `reasonCodes` (canonical) and `reasons` (legacy) on the eligibility endpoints.

## 2. Status vs reason mapping

| Canonical status | Blocking reasons present | Go-online result |
|---|---|---|
| `ELIGIBLE` | none | allowed |
| `ELIGIBILITY_REVIEW` | `REVIEW` reasons only | `403 DRIVER_NOT_ELIGIBLE` |
| `NOT_ELIGIBLE` | at least one `BLOCKING` reason | `403 DRIVER_NOT_ELIGIBLE` |
| `TEMPORARILY_BLOCKED` | at least one `TEMPORARY` reason | `403 DRIVER_NOT_ELIGIBLE` |

`ELIGIBILITY_DATA_UNAVAILABLE` (fail-closed) maps to `NOT_ELIGIBLE` and blocks dispatch, but never
grants permission to continue.

## 3. HTTP status map

| Status | Meaning |
|---|---|
| `200` | Go-offline, eligibility read, audit read |
| `401` | Missing/invalid/expired token |
| `403` | Role/membership/permission, or `DRIVER_NOT_ELIGIBLE` |
| `404` | Driver outside the Operator scope |
| `422` | Invalid `isAvailable` payload |
| `429` | Rate limited |

## 4. Dispatch rejection (non-HTTP)

The pre-dispatch gate does not surface an HTTP error to the customer: it silently skips the
ineligible candidate and continues. The rejection is recorded in the audit log as
`PRE_DISPATCH_REJECTED` with the reason codes and `rideId`, so support can trace why a specific
Driver did not receive a request.

## 5. New audit actions

| Action | Meaning |
|---|---|
| `DISPATCH_RESTRICTED` | Standing eligibility became non-dispatchable; Redis removed. |
| `REDIS_INVALIDATED` | A stale Redis record was removed on a blocked go-online. |
| `PRE_DISPATCH_REJECTED` | A candidate failed the final pre-dispatch validation. |
| `ELIGIBILITY_RESTORED` | Standing eligibility returned to `ELIGIBLE` (no auto-online). |

## 6. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Go-online returns `403 DRIVER_NOT_ELIGIBLE` with no visible document issue | An Admin `BLOCK` override is active (`COMPLIANCE_RESTRICTION_ACTIVE`); check `appliedOverrides`. |
| Driver was eligible a moment ago but is not now | An upstream change (Operator, Vehicle, association, document) re-evaluated them; read a fresh verdict. |
| `dispatchedDriverIds` is empty although Drivers are online | Every nearby candidate failed the final gate; check their `PRE_DISPATCH_REJECTED` audit rows. |
| A blocked Driver still appears in Redis | Cleanup is best-effort; the next `observe`, search reconcile or gate run removes it, and dispatch still refuses them. |
| Driver says "I became eligible but I am still offline" | Correct: restoration never auto-onlines. They must go online. |
| An active ride was cancelled by a restriction | It was not; Part 10 never cancels rides. Check the ride's own cancellation reason. |
