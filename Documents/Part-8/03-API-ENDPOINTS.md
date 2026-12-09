# Part 8 — API Endpoints

All responses use the shared envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver-Vehicle assignment retrieved successfully",
  "data": {}
}
```

Pagination adds `meta: { page, limit, total, totalPage }`.

The Operator is resolved from the authenticated owner/active membership. Operator/Fleet Manager
routes never accept an `operatorId` from the body or query.

---

## 1. Eligible candidates

### `GET /operator/assignments/eligible-drivers`

Permission: `ASSIGNMENT_VIEW`

Query: `search?`, `page?`, `limit?` (max 100)

A Driver is eligible only when:

- the account is active and not deleted;
- the Driver profile is not deleted and KYC is `APPROVED`;
- all mandatory Driver documents are verified and unexpired;
- the driving licence is valid;
- the IMT/CMTVDE registration number is present;
- the Driver has an `ACTIVE` association with the Operator;
- the Operator is `APPROVED` with a valid IMT licence;
- the Driver has no live assignment (`ACTIVE`/`SUSPENDED`).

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
        "email": "{{driverEmail}}",
        "kycStatus": "APPROVED",
        "licenseNumber": "DL-…",
        "licenseExpiresAt": "2035-12-31T00:00:00.000Z",
        "imtDriverRegistrationNumber": "IMT-…",
        "associationId": "…",
        "operatorId": "…",
        "eligible": true,
        "warnings": []
      }
    ],
    "total": 1
  },
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 }
}
```

### `GET /operator/assignments/eligible-vehicles`

Permission: `ASSIGNMENT_VIEW`

A Vehicle is eligible only when:

- it belongs to the Operator;
- `approvalStatus = APPROVED`;
- registration, insurance, periodic inspection and applicable TVDE evidence are current and
  `VERIFIED`;
- vehicle-level expiry dates are in the future;
- it has no live assignment.

The endpoint runs the Part 7 expiry synchronisation before responding.

---

## 2. Create an assignment

### `POST /operator/assignments`

Permission: `ASSIGNMENT_CREATE`

```json
{
  "driverProfileId": "{{part8PrimaryDriverProfileId}}",
  "vehicleId": "{{part8PrimaryVehicleId}}",
  "notes": "Assigned by the Operator"
}
```

Success: `201`

```json
{
  "data": {
    "assignment": {
      "id": "…",
      "status": "ACTIVE",
      "operatorId": "…",
      "driverProfileId": "…",
      "vehicleId": "…",
      "assignedById": "…",
      "assignedAt": "2026-12-09T…",
      "activatedAt": "2026-12-09T…",
      "notes": "Assigned by the Operator",
      "isOperationallyValid": true,
      "invalidityReasons": [],
      "history": [
        { "action": "CREATED", "toStatus": "ACTIVE", "actorId": "…" }
      ]
    }
  }
}
```

A duplicate live assignment returns `409 ASSIGNMENT_CONFLICT`.

---

## 3. List and inspect

### `GET /operator/assignments`

Permission: `ASSIGNMENT_VIEW`

Filters: `status`, `driverProfileId`, `vehicleId`, `search`, `page`, `limit`.

`search` matches Driver name, email, phone, licence number, Vehicle plate, make and model.

### `GET /operator/assignments/history`

Permission: `ASSIGNMENT_VIEW`

Filters: `driverProfileId`, `vehicleId`, `status`, `page`, `limit`.

Returns assignments with their full `history` arrays, scoped to the Operator.

### `GET /operator/assignments/:id`

Permission: `ASSIGNMENT_VIEW`

Returns one assignment with `driver`, `vehicle`, `operator`, operational validity, the previous and
next chain nodes and full audit history. Another Operator’s ID answers `404`.

### `GET /operator/assignments/:id/history`

Permission: `ASSIGNMENT_VIEW`

Returns:

```json
{
  "data": {
    "assignmentId": "…",
    "history": [
      {
        "action": "CREATED",
        "fromStatus": null,
        "toStatus": "ACTIVE",
        "actorId": "…",
        "actorRole": "TVDE_OPERATOR",
        "reason": null,
        "metadata": {},
        "createdAt": "2026-12-09T…"
      }
    ]
  }
}
```

### Dynamic operational validity

Every assignment read computes:

```json
{
  "isOperationallyValid": false,
  "invalidityReasons": [
    { "code": "OPERATOR_ASSOCIATION_SUSPENDED", "message": "…" },
    { "code": "VEHICLE_INSURANCE_EXPIRED", "message": "…" }
  ]
}
```

The stored row is not modified by this evaluation.

---

## 4. Change / reassign

### `POST /operator/assignments/:id/change`

Permission: `ASSIGNMENT_UPDATE`

Only an `ACTIVE` assignment can be changed.

```json
{
  "driverProfileId": "{{part8SecondaryDriverProfileId}}",
  "reason": "Reassigning to another Driver",
  "notes": "Optional replacement notes"
}
```

At least one of `driverProfileId` or `vehicleId` is required. The old row becomes `REPLACED` with
`terminatedAt`, `terminatedById` and `terminationReason`. A new `ACTIVE` row is created with
`previousAssignmentId` pointing to the old row. Both changes are audited in one transaction.

Same Driver and Vehicle returns `400 ASSIGNMENT_UNCHANGED`.

---

## 5. Suspend and reactivate

### `PATCH /operator/assignments/:id/suspend`

Permission: `ASSIGNMENT_SUSPEND`

```json
{ "reason": "Compliance review" }
```

`ACTIVE` → `SUSPENDED`. Sets `suspendedAt`, `suspendedById`, `suspensionReason`. The Driver is
switched offline. The pair remains reserved for conflict prevention.

### `PATCH /operator/assignments/:id/reactivate`

Permission: `ASSIGNMENT_REACTIVATE`

```json
{ "note": "Review cleared" }
```

`SUSPENDED` → `ACTIVE` only after re-running Driver eligibility, Vehicle compliance,
Operator association and conflict checks. Suspension fields are cleared; the audit trail keeps the
history. Drivers are not automatically put online.

Blocked reactivation returns `409 ASSIGNMENT_REACTIVATION_BLOCKED` with the reasons.

---

## 6. Terminate

### `PATCH /operator/assignments/:id/terminate`

Permission: `ASSIGNMENT_TERMINATE`

```json
{ "reason": "Contract ended" }
```

`ACTIVE`/`SUSPENDED` → `TERMINATED`. Sets `terminatedAt`, `terminatedById`,
`terminationReason`, switches the Driver offline and frees the Driver and Vehicle for another
assignment. Neither entity is deleted.

---

## 7. Admin read-only oversight

Mounted at `/admin/assignments`, role `ADMIN`/`SUPER_ADMIN`.

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/assignments` | Filters: `operatorId`, `status`, `driverProfileId`, `vehicleId`, `search` |
| GET | `/admin/assignments/history` | Assignment history with Operator filter |
| GET | `/admin/assignments/:id` | Detail with operational validity and history |
| GET | `/admin/assignments/:id/history` | Audit trail |

Admin mutation is intentionally not exposed. Calling `/operator/assignments` with an Admin token
returns `403`.
