# Admin Panel: Assignment Oversight

For the Admin and Super Admin panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Assignment management belongs to the Operator. Admins have **read-only** oversight: list, detail and
history. There are no Admin create/change/suspend/reactivate/terminate routes.

## Permissions

All four routes below need `admin:driver:view` **or** `admin:vehicle:view`. The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets `403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

## 1. Global list

### `GET /api/v1/admin/assignments`

Query:

| Field | Rules |
|---|---|
| `operatorId` | UUID |
| `status` | `ACTIVE`, `SUSPENDED`, `TERMINATED`, `REPLACED`, legacy `PENDING` |
| `driverProfileId` | UUID |
| `vehicleId` | UUID |
| `search` | Driver name/email/phone/licence, Vehicle plate/make/model; max 120 |
| `page` | ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

`200`:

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

Each item is the assignment detail including `driver`, `vehicle`, `operator`, `isOperationallyValid`,
`invalidityReasons` and `history`.

## 2. History list

### `GET /api/v1/admin/assignments/history`

Same filters; returns assignments with full history, newest `assignedAt` first. `meta` as above.

## 3. Detail

### `GET /api/v1/admin/assignments/:id`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver-Vehicle assignment retrieved successfully",
  "data": {
    "assignment": {
      "id": "a1...",
      "status": "ACTIVE",
      "driver": {},
      "vehicle": {},
      "operator": {},
      "isOperationallyValid": true,
      "invalidityReasons": [],
      "previousAssignment": null,
      "replacedByAssignment": null,
      "history": []
    }
  }
}
```

## 4. Audit trail

### `GET /api/v1/admin/assignments/:id/history`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver-Vehicle assignment audit trail retrieved successfully",
  "data": {
    "assignmentId": "a1...",
    "history": [
      {
        "id": "h1...",
        "action": "CREATED",
        "fromStatus": null,
        "toStatus": "ACTIVE",
        "actorId": "u2...",
        "actorRole": "TVDE_OPERATOR",
        "reason": null,
        "metadata": {},
        "createdAt": "2026-12-10T09:00:00.000Z",
        "actor": {
          "id": "u2...",
          "firstName": "Rui",
          "lastName": "Costa",
          "email": "rui@example.com",
          "phone": null
        }
      }
    ]
  }
}
```

History actions: `CREATED`, `REPLACED`, `SUSPENDED`, `REACTIVATED`, `TERMINATED`.

## 5. Operational validity

Every read computes:

```json
{
  "isOperationallyValid": false,
  "invalidityReasons": [
    { "code": "DRIVER_DOCUMENT_EXPIRED", "message": "..." },
    { "code": "VEHICLE_INSURANCE_EXPIRED", "message": "..." }
  ]
}
```

This is a snapshot; it does not modify the assignment. Use it for support triage.

## 6. What Admins cannot do

| Action | Result |
|---|---|
| Create an assignment | No Admin route |
| Change/reassign | No Admin route |
| Suspend/reactivate/terminate | No Admin route |
| Call an Operator assignment mutation with an Admin token | `403 RBAC_ROLE_FORBIDDEN` |

The Operator/Fleet Manager owns the pair. An Admin can inspect, and can suspend the Driver, Operator
or Vehicle through their own compliance routes, which re-evaluates eligibility.

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token |
| `403` | `RBAC_ROLE_FORBIDDEN` | Non-Admin token on Admin route |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without `admin:driver:view` or `admin:vehicle:view` |
| `404` | `NOT_FOUND` | Assignment missing |
| `422` | `VALIDATION_ERROR` | Bad query/id |
