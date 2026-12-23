# Driver Eligibility: Errors and Troubleshooting

## 1. HTTP status map

| Status | Meaning |
|---|---|
| `400` | Invalid state/body |
| `401` | Missing/invalid/expired token or revoked session |
| `403` | Wrong role, no membership, no `DRIVER_VIEW`, Admin-only action |
| `404` | Driver/override missing or outside Operator scope |
| `409` | Duplicate active override, expired/already revoked, stale state |
| `422` | Validation failure |
| `429` | Rate limited |

## 2. Domain codes

| Code | Status | Cause |
|---|---|---|
| `ELIGIBILITY_OVERRIDE_CONFLICT` | `409` | Active same-kind override exists, or concurrent write |
| `ELIGIBILITY_OVERRIDE_EXPIRED` | `409` | Revoking an already expired override |
| `ELIGIBILITY_OVERRIDE_ALREADY_REVOKED` | `409` | Revoking twice |
| `FORBIDDEN` | `403` | Role/membership/permission/Admin-only |
| `NOT_FOUND` | `404` | Driver/override missing or outside scope |
| `VALIDATION_ERROR` | `422` | Bad query/body/params |

## 3. Validation rules

### List

`status`, `eligible`, `qualified`, `isAvailable`, `reasonCode` (max 80), `scope`, `operatorId` (UUID,
Admin), `kycStatus`, `search` (max 120), `page` ≥ 1, `limit` 1–100.

### History

`trigger` (`EligibilityTrigger`), `eligible` (`true`/`false`), `page`, `limit`.

### Audit

`action` (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`, `STATUS_CHANGED`,
`DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`, `ELIGIBILITY_RESTORED`), `page`,
`limit`.

### Recheck

`note` optional, 3–2000. Empty body accepted.

### Override

| Field | Rule |
|---|---|
| `kind` | `BLOCK` or `EXEMPTION` |
| `reason` | Required 3–1000 |
| `reasonCodes` | EXEMPTION: at least one allow-listed; BLOCK: forbidden |
| `startsAt` | Optional ISO |
| `expiresAt` | Optional; after start; future if no start |
| `note` | Optional 3–2000; audit metadata |

## 4. Common scenarios

### Driver says `GET /driver-eligibility/me` is 404

The route is not mounted. Use `GET /api/v1/drivers/me/eligibility`.

### Driver sees `NOT_ELIGIBLE` but no reason

Read `canonicalReasons`/`reasonCodes`. If the verdict was cached, call eligibility again and check
`calculatedAt`. An `ELIGIBILITY_DATA_UNAVAILABLE` code means the server failed closed; retry/support.

### Operator cannot see a Driver

The Driver must have a live association (`ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`). A terminated
association gives `404`.

### Admin cannot create an override

Check the Admin token and role. Operators cannot create/revoke. An active same-kind override gives
`409 ELIGIBILITY_OVERRIDE_CONFLICT`; revoke the existing one first.

### Override does not change the verdict

An `EXEMPTION` only suppresses its allow-listed codes. A `BLOCK` should make the status
`TEMPORARILY_BLOCKED`. Check `appliedOverrides` and `canonicalReasons`.

### Admin wants a batch recalculation

There is no HTTP batch endpoint. Use per-Driver recheck. Vehicle expiry is background/synchronised;
dispatch validation is internal.

### Driver is eligible but cannot accept a specific ride

`qualified` is false or the ride's vehicle type does not match. The dispatch check is ride-specific;
call eligibility with the ride context is not exposed as an HTTP parameter.

### Go-online is refused with `403 DRIVER_NOT_ELIGIBLE`

Read `errorSources[]`. Common causes: an Admin `BLOCK` (`COMPLIANCE_RESTRICTION_ACTIVE`), a suspended
Operator, an unapproved Vehicle, an expired document, an inactive association or no active
assignment. Do not retry; open the mapped screen.

### A Driver became eligible again but is still offline

Correct. Restoration never auto-onlines. The Driver must press Go Online (`PATCH /profile/me
{ isAvailable: true }`).

### `dispatchedDriverIds` is empty although Drivers are nearby

Every nearby candidate failed the final pre-dispatch check. Support can read the
`PRE_DISPATCH_REJECTED` audit rows (with `metadata.rideId`) to see which Driver and why.

### A blocked Driver is still shown as online somewhere

The verdict is authoritative, not a cached/optimistic online state. Refetch
`GET /drivers/me/eligibility`; the server also clears stale Redis records on the next check.

### An active ride is running when eligibility is lost

Expected for an `IN_PROGRESS` ride: it is never cancelled for this; new offers stop and the Driver
stays offline after it. A ride that has **not started** is released back to `SEARCHING` instead, and
trip actions on it answer `403`.

## 5. UI error mapping

| Error | UI |
|---|---|
| `403` | Show role/permission/membership message; no retry |
| `404` | Remove Driver from scope |
| `409` | Reload verdict/override and show state message |
| `422` | Map fields |
| `429` | Wait; use `Retry-After` if present |

## 6. Reason catalog

All 23 canonical codes, scopes, severities, exact messages and user actions are in
[shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md).
