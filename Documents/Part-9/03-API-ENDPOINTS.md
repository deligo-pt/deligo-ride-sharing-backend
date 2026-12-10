# Part 9 — API Endpoints

All responses use the shared envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver eligibility retrieved successfully",
  "data": {}
}
```

Pagination adds `meta: { page, limit, total, totalPage }`.

The Operator is resolved from the authenticated owner/active membership. Operator routes never
accept an `operatorId` from the body or query. Cross-Operator access answers `404`.

---

## 1. Admin management

Mounted at `/admin/driver-eligibility`. Role `ADMIN` (and `SUPER_ADMIN`).

### `GET /admin/driver-eligibility`

Query:

| Field | Rules |
|---|---|
| `status` | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` |
| `eligible` | `true` / `false` |
| `qualified` | `true` / `false`; ignores context-only reasons |
| `isAvailable` | `true` / `false` |
| `reasonCode` | canonical or legacy reason code, e.g. `DRIVER_VEHICLE_ASSIGNMENT_MISSING` or `VEHICLE_ASSIGNMENT_MISSING` |
| `scope` | `USER`, `DRIVER`, `DOCUMENTS`, `OPERATOR`, `VEHICLE`, `ASSIGNMENT`, `REQUEST`, `ACTIVE_RIDE` |
| `operatorId` | UUID |
| `kycStatus` | KYC enum |
| `search` | name, e-mail, phone, licence number or IMT number, max 120 |
| `page`, `limit` | page ≥ 1, limit 1–100 (default 20) |

Response:

```json
{
  "data": {
    "drivers": [
      {
        "driverProfileId": "…",
        "userId": "…",
        "firstName": "Ready",
        "lastName": "Driver",
        "email": "…",
        "phone": "…",
        "accountStatus": "ACTIVE",
        "kycStatus": "APPROVED",
        "licenseNumber": "DL-…",
        "licenseExpiresAt": "2035-12-31T00:00:00.000Z",
        "imtDriverRegistrationNumber": "IMT-…",
        "isAvailable": false,
        "operatorId": "…",
        "operatorName": "…",
        "operatorStatus": "APPROVED",
        "associationId": "…",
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
        "reasons": [{ "code": "VEHICLE_ASSIGNMENT_MISSING", "scope": "ASSIGNMENT", "message": "…" }],
        "warnings": [],
        "appliedOverrides": [],
        "calculatedAt": "2026-12-10T…"
      }
    ],
    "total": 1
  },
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 }
}
```

### `GET /admin/driver-eligibility/:driverProfileId`

Returns:

```json
{
  "data": {
    "driver": { "driverProfileId": "…", "userId": "…", "…": "…" },
    "eligibility": {
      "status": "NOT_ELIGIBLE",
      "eligible": false,
      "qualified": false,
      "isAvailable": false,
      "reasonCodes": ["DRIVER_VEHICLE_ASSIGNMENT_MISSING"],
      "canonicalReasons": [],
      "reasons": [],
      "warnings": [],
      "appliedOverrides": [],
      "calculatedAt": "2026-12-10T…"
    },
    "overrides": [],
    "history": [],
    "audit": []
  }
}
```

`overrides`, `history` and `audit` include the 20 most recent rows.

### `GET /admin/driver-eligibility/:driverProfileId/history`

Filters: `trigger`, `eligible`, `page`, `limit`. Returns `data.history` plus pagination.

### `GET /admin/driver-eligibility/:driverProfileId/audit`

Filters: `action` (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`),
`page`, `limit`. Returns `data.audit` plus pagination.

### `POST /admin/driver-eligibility/:driverProfileId/recheck`

```json
{ "note": "Operator requested a fresh check" }
```

`note` is optional. The method re-evaluates the Driver, records history only when the standing
changed, and always writes a `RECHECKED` audit row.

### `POST /admin/driver-eligibility/:driverProfileId/overrides`

Create a manual `BLOCK`:

```json
{
  "kind": "BLOCK",
  "reason": "Compliance review",
  "note": "Temporary hold",
  "expiresAt": "2026-12-20T18:00:00.000Z"
}
```

Create an `EXEMPTION`:

```json
{
  "kind": "EXEMPTION",
  "reason": "Document renewal in progress",
  "reasonCodes": ["DRIVER_DOCUMENT_EXPIRED"],
  "startsAt": "2026-12-10T09:00:00.000Z",
  "expiresAt": "2026-12-20T18:00:00.000Z"
}
```

Rules:

- only one `ACTIVE` override of each kind per Driver;
- `reason` is 3–1000 characters;
- `expiresAt` must be after `startsAt`;
- `BLOCK` takes no `reasonCodes`;
- `EXEMPTION` needs at least one allow-listed code;
- `note` is stored in the audit metadata, not on the override row.

Success: `201`, with the same shape as the detail endpoint.

### `PATCH /admin/driver-eligibility/:driverProfileId/overrides/:overrideId/revoke`

```json
{ "reason": "Review cleared" }
```

`ACTIVE` → `REVOKED`. Writes `OVERRIDE_REVOKED` and re-evaluates the Driver.

---

## 2. Operator / Fleet Manager

Mounted at `/operator/driver-eligibility`. Roles `TVDE_OPERATOR` and `FLEET_MANAGER`.
Requires `DRIVER_VIEW` and a live association with the authenticated Operator.

| Method | Path | Notes |
|---|---|---|
| GET | `/operator/driver-eligibility` | Same filters as Admin, always scoped to the Operator |
| GET | `/operator/driver-eligibility/:driverProfileId` | 404 outside the Operator |
| GET | `/operator/driver-eligibility/:driverProfileId/history` | History |
| GET | `/operator/driver-eligibility/:driverProfileId/audit` | Management audit |
| POST | `/operator/driver-eligibility/:driverProfileId/recheck` | Body `{ note? }` |

Operators cannot create or revoke overrides. Calling the Admin override route with an Operator
token answers `403 FORBIDDEN`.

---

## 3. Driver self

### `GET /drivers/me/eligibility`

Existing Part 2 endpoint. Part 9 adds `appliedOverrides` to the response:

```json
{
  "data": {
    "status": "TEMPORARILY_BLOCKED",
    "eligible": false,
    "qualified": false,
    "isAvailable": false,
    "reasonCodes": ["COMPLIANCE_RESTRICTION_ACTIVE"],
    "canonicalReasons": [
      {
        "code": "COMPLIANCE_RESTRICTION_ACTIVE",
        "scope": "COMPLIANCE",
        "message": "An active compliance or operational restriction applies",
        "severity": "TEMPORARY"
      }
    ],
    "reasons": [{ "code": "DRIVER_MANUALLY_BLOCKED", "message": "…" }],
    "warnings": [],
    "calculatedAt": "2026-12-10T…",
    "appliedOverrides": [
      {
        "id": "…",
        "kind": "BLOCK",
        "reason": "Compliance review",
        "expiresAt": null
      }
    ]
  }
}
```

### `GET /drivers/me/eligibility/history`

Filters: `trigger`, `eligible`, `page`, `limit`. A Driver can read only their own history.

---

## 4. Status codes

| Status | Meaning |
|---|---|
| `200` | Read, recheck or revoke |
| `201` | Override created |
| `400` | Invalid state on the target |
| `401` | Missing/invalid/revoked token |
| `403` | Role, membership, `DRIVER_VIEW` or Admin-only override |
| `404` | Driver or override not found, or outside the Operator scope |
| `409` | Duplicate active override, expired/already revoked, stale state |
| `422` | Zod validation failure |
| `429` | Rate limited |
