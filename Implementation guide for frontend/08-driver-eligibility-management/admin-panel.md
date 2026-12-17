# Admin Panel: Driver Eligibility Management

For the Admin and Super Admin panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## Permissions

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes. None of these routes needs step-up.

| Endpoint | Permission |
|---|---|
| `GET /admin/driver-eligibility`, `/:driverProfileId`, `/history`, `/audit`; `POST .../recheck` | `admin:driver-eligibility:view` |
| `PATCH .../compliance` | `admin:driver-document:verify` |
| `POST .../overrides`, `PATCH .../overrides/:overrideId/revoke` | `SUPER_ADMIN` only (no permission grants it to an `ADMIN`) |

## 1. Eligibility queue

### `GET /api/v1/admin/driver-eligibility`

Query:

| Field | Rules |
|---|---|
| `status` | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` |
| `eligible` | `true` / `false` |
| `qualified` | `true` / `false` |
| `isAvailable` | `true` / `false` |
| `reasonCode` | Canonical or legacy code, max 80 |
| `scope` | `USER`, `DRIVER`, `DOCUMENTS`, `OPERATOR`, `VEHICLE`, `ASSIGNMENT`, `REQUEST`, `ACTIVE_RIDE` |
| `operatorId` | UUID |
| `kycStatus` | KYC enum |
| `search` | Name/email/phone/licence/IMT; max 120 |
| `page` | ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility retrieved successfully",
  "data": {
    "drivers": [
      {
        "driverProfileId": "d1...",
        "userId": "u1...",
        "firstName": "Ready",
        "lastName": "Driver",
        "email": "driver.ready@deligo.test",
        "phone": null,
        "accountStatus": "ACTIVE",
        "kycStatus": "APPROVED",
        "licenseNumber": "DL-...",
        "licenseExpiresAt": "2035-12-31T00:00:00.000Z",
        "imtDriverRegistrationNumber": "IMT-...",
        "isAvailable": false,
        "operatorId": "o9b8...",
        "operatorName": "Deligo Urban",
        "operatorStatus": "APPROVED",
        "associationId": "as1...",
        "associationStatus": "ACTIVE",
        "status": "NOT_ELIGIBLE",
        "eligible": false,
        "qualified": false,
        "reasonCodes": ["DRIVER_VEHICLE_ASSIGNMENT_MISSING"],
        "canonicalReasons": [],
        "reasons": [],
        "warnings": [],
        "appliedOverrides": [],
        "calculatedAt": "2026-12-10T09:00:00.000Z"
      }
    ],
    "total": 1
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

The queue recalculates each profile on read. `observe` records a history row only if the verdict
changed.

## 2. Detail

### `GET /api/v1/admin/driver-eligibility/:driverProfileId`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility retrieved successfully",
  "data": {
    "driver": {},
    "compliance": {
      "criminalRecordStatus": "VALID",
      "criminalRecordCheckedAt": "2026-12-10T09:00:00.000Z",
      "criminalRecordValidUntil": "2027-12-31T00:00:00.000Z",
      "imtRegistrationExpiresAt": "2028-06-30T00:00:00.000Z"
    },
    "eligibility": {},
    "overrides": [],
    "history": [],
    "audit": []
  }
}
```

`compliance` holds the current values from [Compliance verification](#compliance-verification).
`criminalRecordStatus` is `PENDING` until an Admin records an outcome, and the three dates are `null`
until set. Only this Admin endpoint returns it; the Operator detail endpoint does not.

`overrides`, `history` and `audit` are the 20 most recent rows.

## 3. History and audit

### `GET .../:driverProfileId/history`

Filters: `trigger?`, `eligible?`, `page?`, `limit?`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility history retrieved successfully",
  "data": {
    "driverProfileId": "d1...",
    "driverUserId": "u1...",
    "history": [
      {
        "id": "h1...",
        "driverProfileId": "d1...",
        "seq": 12,
        "previousEligible": true,
        "eligible": false,
        "reasonCodes": ["DRIVER_VEHICLE_ASSIGNMENT_MISSING"],
        "previousStatus": "ELIGIBLE",
        "status": "NOT_ELIGIBLE",
        "reasons": [
          {
            "code": "DRIVER_VEHICLE_ASSIGNMENT_MISSING",
            "scope": "ASSIGNMENT",
            "message": "The Driver has no active Vehicle assignment",
            "severity": "BLOCKING"
          }
        ],
        "calculatedAt": "2026-12-10T09:00:00.000Z",
        "trigger": "ASSIGNMENT_CHANGE",
        "createdAt": "2026-12-10T09:00:00.000Z"
      }
    ],
    "total": 1
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

### `GET .../:driverProfileId/audit`

Filters: `action?` (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`,
`STATUS_CHANGED`, `DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`,
`ELIGIBILITY_RESTORED`), `page?`, `limit?`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility audit trail retrieved successfully",
  "data": {
    "driverProfileId": "d1...",
    "driverUserId": "u1...",
    "audit": [
      {
        "id": "au1...",
        "driverProfileId": "d1...",
        "action": "RECHECKED",
        "actorId": "u6...",
        "actor": {
          "id": "u6...",
          "firstName": "Admin",
          "lastName": "User",
          "email": "admin@deligo.test",
          "phone": null,
          "status": "ACTIVE",
          "isDeleted": false
        },
        "actorRole": "ADMIN",
        "reason": "Operator requested a fresh check",
        "metadata": {},
        "createdAt": "2026-12-10T09:10:00.000Z"
      }
    ],
    "total": 1
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

## 4. Force recalculate (recheck)

### `POST /api/v1/admin/driver-eligibility/:driverProfileId/recheck`

```json
{ "note": "Compliance requested a fresh check" }
```

`note` optional, 3–2000. Empty body accepted.

`200` returns `data.driver` and `data.eligibility`. Always writes a `RECHECKED` audit row; writes
history only if the standing changed.

## Compliance verification

### `PATCH /api/v1/admin/driver-eligibility/:driverProfileId/compliance`

Admin only. The only way to record a Driver's criminal-record outcome and IMT registration expiry.
Until both are recorded the Driver is not eligible.

```json
{
  "criminalRecordStatus": "VALID",
  "criminalRecordValidUntil": "2027-12-31T00:00:00Z",
  "imtRegistrationExpiresAt": "2028-06-30T00:00:00Z",
  "note": "Certificate checked"
}
```

| Field | Rule |
|---|---|
| `criminalRecordStatus` | `PENDING`, `VALID`, `EXPIRED`, `REJECTED`, `NOT_REQUIRED` |
| `criminalRecordValidUntil` | Required and future when `VALID`; not allowed otherwise |
| `imtRegistrationExpiresAt` | Future date; `null` withdraws the verification |
| `note` | Optional, 3 characters or more; kept in the audit |

Send `criminalRecordStatus`, `imtRegistrationExpiresAt`, or both.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver compliance verification recorded successfully",
  "data": {
    "driver": {},
    "compliance": {
      "criminalRecordStatus": "VALID",
      "criminalRecordCheckedAt": "2026-12-10T09:00:00.000Z",
      "criminalRecordValidUntil": "2027-12-31T00:00:00.000Z",
      "imtRegistrationExpiresAt": "2028-06-30T00:00:00.000Z"
    },
    "eligibility": {}
  }
}
```

`driver`, `compliance` and `eligibility` have the same shape as on the [detail screen](#2-detail),
which returns the current values on later visits. The change is audited as `COMPLIANCE_VERIFIED`
with the values before and after.

| Status | Cause |
|---|---|
| `404` | Driver profile not found |
| `409` | IMT expiry sent for a Driver with no IMT registration number |
| `422` | Missing both fields, past date, wrong date/status combination |

## 5. Temporary compliance block

### `POST /api/v1/admin/driver-eligibility/:driverProfileId/overrides`

`SUPER_ADMIN` only; hide the override buttons for an `ADMIN` (`403 RBAC_ROLE_FORBIDDEN`). The same
applies to exemptions and revoking.

Create a `BLOCK`:

```json
{
  "kind": "BLOCK",
  "reason": "Compliance review",
  "note": "Temporary hold",
  "expiresAt": "2026-12-20T18:00:00Z"
}
```

Rules:

- Only one `ACTIVE` override of each kind per Driver.
- `reason` required, 3–1000.
- `BLOCK` takes no `reasonCodes`.
- `expiresAt` optional; if set, after `startsAt`; if `startsAt` omitted, in the future.
- A BLOCK adds `DRIVER_MANUALLY_BLOCKED` and canonical `COMPLIANCE_RESTRICTION_ACTIVE`; the status
  becomes `TEMPORARILY_BLOCKED`.
- The Driver is switched offline and notified.
- `note` goes to audit metadata, not the override row.

`201` returns the same shape as the detail endpoint (`driver`, `eligibility`, `overrides`, `history`,
`audit`).

## 6. Temporary exemption

```json
{
  "kind": "EXEMPTION",
  "reason": "Document renewal in progress",
  "reasonCodes": ["DRIVER_DOCUMENT_EXPIRED"],
  "startsAt": "2026-12-10T09:00:00Z",
  "expiresAt": "2026-12-20T18:00:00Z"
}
```

Allowed reason codes:

- `DRIVER_DOCUMENT_EXPIRED`
- `DRIVER_DOCUMENT_EXPIRY_MISSING`
- `VEHICLE_DOCUMENT_EXPIRED`
- `VEHICLE_DOCUMENT_EXPIRY_MISSING`
- `OPERATOR_LICENCE_EXPIRY_MISSING`

An EXEMPTION suppresses only those codes. It never exempts identity, account, KYC, association,
assignment, vehicle-approval or active-ride blockers. The underlying data is not changed.

`201` returns the detail shape.

## 7. Revoke an override

### `PATCH /api/v1/admin/driver-eligibility/:driverProfileId/overrides/:overrideId/revoke`

```json
{ "reason": "Review cleared" }
```

`reason` required, 3–1000.

- `ACTIVE` -> `REVOKED`.
- Writes `OVERRIDE_REVOKED`.
- Re-evaluates the Driver.
- Notifies the Driver.
- `409 ELIGIBILITY_OVERRIDE_EXPIRED` if already expired.
- `409 ELIGIBILITY_OVERRIDE_ALREADY_REVOKED` if already revoked.
- `409 ELIGIBILITY_OVERRIDE_CONFLICT` on a concurrent change.

`200` returns the detail shape.

## 8. Batch expiry and live dispatch

There is **no** Admin HTTP endpoint for a batch eligibility recalculation or a live dispatch check.

What exists:

- Vehicle expiry is synchronised on vehicle list/detail and by the background vehicle sweep.
- Eligibility is re-evaluated after KYC, Driver document, registration, association, contract,
  Operator, vehicle, assignment, account-status and compliance-verification changes.
- An hourly background sweep re-evaluates Drivers whose licence, document, certificate, contract,
  override or criminal-record validity has expired (history `trigger`: `EXPIRY_SWEEP`).
- `validateDriverForDispatch` is the internal fail-closed check used by booking/dispatch/acceptance.
- The closest Admin action is a per-Driver `recheck`.
- `GET /drivers/me/eligibility` is a manual check for the Driver.

Do not add a "Run batch" button unless a backend endpoint is added.

### Dispatch restriction audit (Part 10)

Part 10 records dispatch-specific events in the same audit trail. Filter with `action=`:

| `action` | What happened |
|---|---|
| `DISPATCH_RESTRICTED` | The Driver became non-dispatchable; Redis records removed. |
| `REDIS_INVALIDATED` | A stale Redis record was removed on a blocked go-online. |
| `PRE_DISPATCH_REJECTED` | The Driver failed the final check before a ride request; `metadata.rideId` names the ride. |
| `ELIGIBILITY_RESTORED` | The Driver returned to `ELIGIBLE`; not auto-onlined (`metadata.autoOnline: false`). |

These rows have `actorRole: "SYSTEM"` and no actor. Show them on a "Dispatch activity" tab and do not
offer a "put online" action. See
[shared-dispatch-integration.md](shared-dispatch-integration.md).

## 9. Reason catalog

Use [shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md) to render every
canonical code with its scope, severity and user action.

## 10. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token expired/revoked |
| `403` | `RBAC_ROLE_FORBIDDEN` | Non-Admin on Admin route, or an `ADMIN` on an override route |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without the permission |
| `404` | `NOT_FOUND` | Driver/override missing |
| `409` | `ELIGIBILITY_OVERRIDE_CONFLICT` | Active same-kind override or concurrent write |
| `409` | `ELIGIBILITY_OVERRIDE_EXPIRED` | Revoking an expired override |
| `409` | `ELIGIBILITY_OVERRIDE_ALREADY_REVOKED` | Revoking twice |
| `422` | `VALIDATION_ERROR` | Bad query/body/reasonCode |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests |
