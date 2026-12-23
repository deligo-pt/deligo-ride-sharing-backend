# Operator Panel: Driver Eligibility

For the TVDE Operator and Fleet Manager panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Access requires `DRIVER_VIEW`. The Operator is resolved from the owner/membership. A Driver outside
the Operator's live associations is `404`.

**Fleet Managers of several Operators** send `X-Operator-Id: <TvdeOperator id>` on every request
in this guide, otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

## 1. List eligible/ineligible Drivers

### `GET /api/v1/operator/driver-eligibility`

Query:

| Field | Rules |
|---|---|
| `status` | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` |
| `eligible` | `true` / `false` |
| `qualified` | `true` / `false` |
| `isAvailable` | `true` / `false` |
| `reasonCode` | Canonical or legacy code, e.g. `DRIVER_VEHICLE_ASSIGNMENT_MISSING` |
| `scope` | `USER`, `DRIVER`, `DOCUMENTS`, `OPERATOR`, `VEHICLE`, `ASSIGNMENT`, `REQUEST`, `ACTIVE_RIDE` |
| `kycStatus` | KYC enum |
| `search` | Name/email/phone/licence/IMT; max 120 |
| `page` | ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

Do not send `operatorId`; a Fleet Manager names the Operator with the `X-Operator-Id` header.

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
        "canonicalReasons": [
          {
            "code": "DRIVER_VEHICLE_ASSIGNMENT_MISSING",
            "scope": "ASSIGNMENT",
            "message": "The Driver has no active Vehicle assignment",
            "severity": "BLOCKING"
          }
        ],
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

## 2. Detail

### `GET /api/v1/operator/driver-eligibility/:driverProfileId`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility retrieved successfully",
  "data": {
    "driver": {},
    "eligibility": {},
    "overrides": [],
    "history": [],
    "audit": []
  }
}
```

`overrides`, `history` and `audit` are the 20 most recent rows. `driver` is the profile summary;
`eligibility` is the verdict.

## 3. History and audit

| Method | Path | Returns |
|---|---|---|
| GET | `.../:driverProfileId/history` | `data.driverProfileId`, `data.driverUserId`, `data.history[]`, `data.total` + `meta` |
| GET | `.../:driverProfileId/audit` | `data.driverProfileId`, `data.driverUserId`, `data.audit[]`, `data.total` + `meta` |

History filters: `trigger?`, `eligible?`, `page?`, `limit?`. Each history row includes the legacy
`reasonCodes` plus the canonical `status`, `previousStatus`, `reasons` (full objects) and
`calculatedAt` (same shape as the Driver app's history).
Audit filters: `action?` (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`,
`STATUS_CHANGED`, `DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`,
`ELIGIBILITY_RESTORED`), `page?`, `limit?`.

Operators can read the audit but cannot create/revoke overrides.

The four dispatch actions (`DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`,
`ELIGIBILITY_RESTORED`) are system events (`actorRole: "SYSTEM"`). Show them on a "Dispatch activity"
tab; see [shared-dispatch-integration.md](shared-dispatch-integration.md).

## 4. Trigger a recheck

### `POST /api/v1/operator/driver-eligibility/:driverProfileId/recheck`

```json
{ "note": "Operator requested a fresh check" }
```

`note` optional, 3–2000 characters. An empty body is accepted.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility rechecked successfully",
  "data": {
    "driver": {},
    "eligibility": {
      "status": "ELIGIBLE",
      "eligible": true,
      "qualified": true,
      "isAvailable": false,
      "reasonCodes": [],
      "canonicalReasons": [],
      "reasons": [],
      "warnings": [],
      "appliedOverrides": [],
      "calculatedAt": "2026-12-10T09:10:00.000Z"
    }
  }
}
```

A recheck writes an audit row every time; a history row only if the standing changed.

## 5. What the Operator cannot do

| Action | Result |
|---|---|
| Create a BLOCK override | No Operator route; `403` on the Admin route |
| Create an EXEMPTION | No Operator route |
| Revoke an override | No Operator route |
| See another Operator's Driver | `404` |
| Change eligibility directly | No route |

Operators can read and request a recheck. Compliance overrides are Admin-only, so the party that
benefits from Driver availability cannot exempt its own gaps.

## 6. UI rules

- Show `status` and `eligible`; use the reason catalog for actions.
- Group reasons by scope.
- Show `warnings` separately from blockers.
- Show `appliedOverrides` with the Admin reason and expiry.
- On `404`, remove the Driver from the local fleet view.
- On `403`, check `DRIVER_VIEW` and membership.

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token expired/revoked |
| `403` | `FORBIDDEN` | No active membership / no `DRIVER_VIEW` |
| `404` | `NOT_FOUND` | Driver not in this Operator |
| `422` | `VALIDATION_ERROR` | Bad query/body |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests |
