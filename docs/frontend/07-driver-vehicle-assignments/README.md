# 07 — Driver–Vehicle Assignments

This folder covers the link between one Driver and one Vehicle for one Operator: candidate lists,
create, change/reassign, suspend, reactivate, terminate, operational validity and Admin oversight.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Operator panel: assignments](operator-panel.md) | Create, change, suspend, reactivate, terminate |
| [Fleet Manager panel: assignments](fleet-manager-panel.md) | Permission-scoped assignment access |
| [Driver app: my assignment](driver-app.md) | Read the current vehicle/assignment through the Driver view |
| [Admin panel: assignment oversight](admin-panel.md) | Global read-only list/detail/history |
| [Shared: assignment lifecycle and conflicts](shared-assignment-lifecycle-and-conflicts.md) | Status model, validity, conflict rules |
| [Errors and troubleshooting](errors-and-troubleshooting.md) | Domain errors and UI handling |

## 2. Endpoint map

### Operator / Fleet Manager — `/operator/assignments`

A Fleet Manager of several Operators also sends `X-Operator-Id: <TvdeOperator id>` on these requests,
otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

| Method | Path | Permission |
|---|---|---|
| GET | `/api/v1/operator/assignments/eligible-drivers` | `ASSIGNMENT_VIEW` |
| GET | `/api/v1/operator/assignments/eligible-vehicles` | `ASSIGNMENT_VIEW` |
| GET | `/api/v1/operator/assignments/history` | `ASSIGNMENT_VIEW` |
| GET | `/api/v1/operator/assignments` | `ASSIGNMENT_VIEW` |
| POST | `/api/v1/operator/assignments` | `ASSIGNMENT_CREATE` |
| GET | `/api/v1/operator/assignments/:id/history` | `ASSIGNMENT_VIEW` |
| GET | `/api/v1/operator/assignments/:id` | `ASSIGNMENT_VIEW` |
| POST | `/api/v1/operator/assignments/:id/change` | `ASSIGNMENT_UPDATE` |
| PATCH | `/api/v1/operator/assignments/:id/suspend` | `ASSIGNMENT_SUSPEND` |
| PATCH | `/api/v1/operator/assignments/:id/reactivate` | `ASSIGNMENT_REACTIVATE` |
| PATCH | `/api/v1/operator/assignments/:id/terminate` | `ASSIGNMENT_TERMINATE` |

### Admin read-only — `/admin/assignments`

| Method | Path |
|---|---|
| GET | `/api/v1/admin/assignments` |
| GET | `/api/v1/admin/assignments/history` |
| GET | `/api/v1/admin/assignments/:id` |
| GET | `/api/v1/admin/assignments/:id/history` |

Admin mutation is intentionally absent.

## 3. Statuses

| Status | Meaning |
|---|---|
| `ACTIVE` | Driver and Vehicle are operationally paired |
| `SUSPENDED` | Pair reserved but disabled |
| `TERMINATED` | Closed; Driver and Vehicle freed |
| `REPLACED` | Closed because a newer assignment replaced it |
| `PENDING` | Legacy value; new code never writes it |

## 4. Assignment object

```json
{
  "id": "a1...",
  "status": "ACTIVE",
  "operatorId": "o9b8...",
  "tvdeOperatorId": "o9b8...",
  "driverProfileId": "d1...",
  "vehicleId": "v1...",
  "assignedById": "u2...",
  "assignedBy": { "id": "u2...", "firstName": "Rui", "lastName": "Costa" },
  "assignedAt": "2026-12-10T09:00:00.000Z",
  "activatedAt": "2026-12-10T09:00:00.000Z",
  "notes": "Assigned by the Operator",
  "suspendedAt": null,
  "suspendedById": null,
  "suspendedBy": null,
  "suspensionReason": null,
  "terminatedAt": null,
  "terminatedById": null,
  "terminatedBy": null,
  "terminationReason": null,
  "previousAssignmentId": null,
  "previousAssignment": null,
  "replacedByAssignmentId": null,
  "replacedByAssignment": null,
  "driver": {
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
    "isAvailable": false
  },
  "vehicle": {
    "id": "v1...",
    "status": "APPROVED",
    "approvalStatus": "APPROVED",
    "make": "Toyota",
    "brand": "Toyota",
    "model": "Corolla",
    "registrationPlate": "AA-12-BB",
    "licensePlate": "AA-12-BB",
    "vehicleType": "Sedan",
    "vehicleClass": "COMFORT"
  },
  "operator": {
    "id": "o9b8...",
    "userId": "u4...",
    "tradingName": "Deligo Urban",
    "status": "APPROVED",
    "imtLicenceNumber": "IMT-123",
    "licenceExpiresAt": "2027-12-31T00:00:00.000Z"
  },
  "isOperationallyValid": true,
  "invalidityReasons": [],
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T09:00:00.000Z"
}
```

Detail adds `history[]`. `isOperationallyValid` and `invalidityReasons` are computed on every read;
the stored status is not modified.

## 5. One live pair

A Driver can have one live assignment (`ACTIVE` or `SUSPENDED`), and a Vehicle can have one live
assignment. The database enforces this with partial unique indexes. Creating/changing a second one is
`409 ASSIGNMENT_CONFLICT`.

A `SUSPENDED` assignment still reserves both the Driver and the Vehicle. Terminate it to free them.

## 6. Eligibility is not the same as assignment

An `ACTIVE` assignment is necessary but not sufficient for dispatch. The Driver also needs:

- active account and approved KYC;
- valid Driver documents;
- an active Operator association and valid Operator licence;
- an approved, compliant Vehicle that belongs to the same Operator;
- no active ride.

Read `isOperationallyValid` and `invalidityReasons` on the assignment, and use
`GET /api/v1/drivers/me/eligibility` for the full verdict.
