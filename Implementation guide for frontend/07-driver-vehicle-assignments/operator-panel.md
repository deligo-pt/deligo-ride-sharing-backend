# Operator Panel: Driver–Vehicle Assignments

For the TVDE Operator and Fleet Manager panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Permissions: `ASSIGNMENT_VIEW`, `ASSIGNMENT_CREATE`, `ASSIGNMENT_UPDATE`, `ASSIGNMENT_SUSPEND`,
`ASSIGNMENT_REACTIVATE`, `ASSIGNMENT_TERMINATE`. The owner has all; a Fleet Manager needs the
specific permission.

**Fleet Managers of several Operators** send `X-Operator-Id: <TvdeOperator id>` on every request
in this guide, otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

## 1. Eligible Drivers

### `GET /api/v1/operator/assignments/eligible-drivers`

Query: `search?`, `page?`, `limit?` (max 100).

Only Drivers who:

- are active, role `DRIVER`, not deleted;
- have `kycStatus: APPROVED`;
- have valid mandatory documents and licence, verified `GROUP_2` and `CMTVDE` certificates, an IMT
  registration number with an Admin-verified future expiry, and a recorded criminal-record check;
- have a live association with this Operator (`ACTIVE`, or a pending `TERMINATION_REQUESTED` shown as
  a warning);
- have no live assignment (`ACTIVE`/`SUSPENDED`).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Eligible Drivers retrieved successfully",
  "data": {
    "drivers": [
      {
        "driverProfileId": "d1...",
        "userId": "u1...",
        "firstName": "Ana",
        "lastName": "Silva",
        "email": "ana@example.com",
        "phone": null,
        "kycStatus": "APPROVED",
        "licenseNumber": "DL-123456",
        "licenseExpiresAt": "2035-12-31T00:00:00.000Z",
        "imtDriverRegistrationNumber": "IMT-12345",
        "isAvailable": false,
        "associationId": "as1...",
        "operatorId": "o9b8...",
        "eligible": true,
        "warnings": []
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

## 2. Eligible Vehicles

### `GET /api/v1/operator/assignments/eligible-vehicles`

Query: `search?`, `page?`, `limit?`.

Only vehicles that:

- belong to this Operator;
- are `APPROVED`;
- have current mandatory documents/dates verified and valid;
- have no live assignment.

The endpoint also synchronises vehicle expiry first.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Eligible Vehicles retrieved successfully",
  "data": {
    "vehicles": [],
    "total": 0
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 0,
    "totalPage": 1
  }
}
```

Each vehicle uses the vehicle object plus `eligible` and `warnings`.

## 3. Create an assignment

### `POST /api/v1/operator/assignments`

Permission: `ASSIGNMENT_CREATE`.

```json
{
  "driverProfileId": "d1...",
  "vehicleId": "v1...",
  "notes": "Assigned by the Operator"
}
```

`notes` optional, max 2000.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Driver-Vehicle assignment created successfully",
  "data": {
    "assignment": {
      "id": "a1...",
      "status": "ACTIVE",
      "driverProfileId": "d1...",
      "vehicleId": "v1...",
      "operatorId": "o9b8...",
      "assignedAt": "2026-12-10T09:00:00.000Z",
      "activatedAt": "2026-12-10T09:00:00.000Z",
      "notes": "Assigned by the Operator",
      "isOperationallyValid": true,
      "invalidityReasons": [],
      "history": [
        { "action": "CREATED", "fromStatus": null, "toStatus": "ACTIVE" }
      ]
    }
  }
}
```

The assignment is created `ACTIVE` immediately. A duplicate live pair is `409 ASSIGNMENT_CONFLICT`.
A Driver/Vehicle eligibility gap is `409 ASSIGNMENT_DRIVER_NOT_ELIGIBLE`,
`ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` or `ASSIGNMENT_NOT_ELIGIBLE`, with `errorSources` paths
`driver.<code>` and `vehicle.<code>`.

## 4. List and inspect

| Method | Path | Query |
|---|---|---|
| GET | `/api/v1/operator/assignments` | `status?`, `driverProfileId?`, `vehicleId?`, `search?`, `page?`, `limit?` |
| GET | `/api/v1/operator/assignments/history` | `driverProfileId?`, `vehicleId?`, `status?`, `page?`, `limit?` |
| GET | `/api/v1/operator/assignments/:id` | detail + history |
| GET | `/api/v1/operator/assignments/:id/history` | audit trail |

List response:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver-Vehicle assignments retrieved successfully",
  "data": {
    "assignments": [],
    "total": 0
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 0,
    "totalPage": 1
  }
}
```

`search` matches Driver name/email/phone/licence and Vehicle plate/make/model. Another Operator's id
is `404`.

## 5. Change / reassign

### `POST /api/v1/operator/assignments/:id/change`

Permission: `ASSIGNMENT_UPDATE`.

Only an `ACTIVE` assignment can be changed.

```json
{
  "driverProfileId": "d2...",
  "vehicleId": "v2...",
  "reason": "Reassigning to another Driver",
  "notes": "Optional replacement notes"
}
```

At least one of `driverProfileId` or `vehicleId`. If both resolve to the current pair,
`400 ASSIGNMENT_UNCHANGED`.

What happens:

- old row -> `REPLACED` with terminated fields;
- new row -> `ACTIVE`, `previousAssignmentId` points to old;
- if the Driver changed, the old Driver is switched offline;
- both history rows are written in one transaction;
- `200` returns the **new** assignment detail.

## 6. Suspend

### `PATCH /api/v1/operator/assignments/:id/suspend`

Permission: `ASSIGNMENT_SUSPEND`.

```json
{ "reason": "Compliance review" }
```

`ACTIVE` -> `SUSPENDED`. Sets suspension fields, switches the Driver offline, keeps the pair
reserved. `200` returns the detail.

## 7. Reactivate

### `PATCH /api/v1/operator/assignments/:id/reactivate`

Permission: `ASSIGNMENT_REACTIVATE`.

```json
{ "note": "Review cleared" }
```

`SUSPENDED` -> `ACTIVE` only after re-running:

- Driver eligibility;
- Vehicle compliance;
- Operator association/licence;
- conflict checks.

If blocked: `409 ASSIGNMENT_REACTIVATION_BLOCKED` with reasons. Suspension fields are cleared.
The Driver is **not** automatically put online. `200`.

## 8. Terminate

### `PATCH /api/v1/operator/assignments/:id/terminate`

Permission: `ASSIGNMENT_TERMINATE`.

```json
{ "reason": "Contract ended" }
```

`ACTIVE`/`SUSPENDED` -> `TERMINATED`. Driver offline; Driver and Vehicle freed. `200`.

## 9. Operational validity

Every read computes:

```json
{
  "isOperationallyValid": false,
  "invalidityReasons": [
    { "code": "OPERATOR_ASSOCIATION_SUSPENDED", "message": "..." },
    { "code": "VEHICLE_INSURANCE_EXPIRED", "message": "..." }
  ]
}
```

Use this badge in the UI, but still call `GET /drivers/me/eligibility` for the final dispatch verdict.
A stored `ACTIVE` assignment can be operationally invalid.

## 10. UI action matrix

| Status | Actions |
|---|---|
| `ACTIVE` | Change, suspend, terminate, view history |
| `SUSPENDED` | Reactivate, terminate, view history |
| `TERMINATED` | View |
| `REPLACED` | View previous/next chain |

## 11. Errors

| Status | `code` | Cause |
|---|---|---|
| `403` | `FORBIDDEN` | Missing permission / not approved Operator |
| `404` | `NOT_FOUND` | Driver/Vehicle/assignment outside scope |
| `409` | `ASSIGNMENT_CONFLICT` | Live assignment already exists |
| `409` | `ASSIGNMENT_INVALID_STATE` | Action not allowed from status |
| `409` | `ASSIGNMENT_DRIVER_NOT_ELIGIBLE` | Driver-side check failed |
| `409` | `ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` | Vehicle-side check failed |
| `409` | `ASSIGNMENT_NOT_ELIGIBLE` | Both failed |
| `409` | `ASSIGNMENT_REACTIVATION_BLOCKED` | Reactivation checks failed |
| `400` | `ASSIGNMENT_UNCHANGED` | Replacement resolves to same pair |
| `422` | `VALIDATION_ERROR` | Bad body/query/id |
