# Shared: Assignment Lifecycle and Conflicts

## 1. Statuses

| Status | Reserves Driver/Vehicle? | Meaning |
|---|---|---|
| `ACTIVE` | Yes | Operationally paired |
| `SUSPENDED` | Yes | Temporarily disabled |
| `TERMINATED` | No | Closed |
| `REPLACED` | No | Closed because a newer assignment replaced it |
| `PENDING` | Legacy | New code never writes it |

## 2. Transitions

```text
Create -> ACTIVE
ACTIVE -> SUSPENDED -> ACTIVE
ACTIVE/SUSPENDED -> TERMINATED
ACTIVE -> REPLACED (change/reassign)
```

A change/reassign creates a new row and marks the old one `REPLACED`, linked via
`previousAssignmentId`. Nothing is deleted.

## 3. One live pair

- A Driver may have one `ACTIVE`/`SUSPENDED` assignment.
- A Vehicle may have one `ACTIVE`/`SUSPENDED` assignment.
- The database partial unique indexes enforce this.
- A `SUSPENDED` assignment still reserves both; terminate it to free them.
- `TERMINATED`/`REPLACED` are closed and do not block a new assignment.

Suspending or terminating the Driver's association with the Operator terminates the assignment
automatically; reinstating does not restore it.

## 4. Creation requirements

A pair can be created when:

1. the Driver belongs to the Operator and has a live association (`ACTIVE`; a pending
   `TERMINATION_REQUESTED` is accepted with a warning, not blocked);
2. the Driver account is active, KYC approved, documents/licence valid, verified **`GROUP_2` and
   `CMTVDE` certificates**, an **IMT registration number with an Admin-verified future expiry**, and a
   recorded criminal-record check (`VALID` and in date, or `NOT_REQUIRED`);
3. the Vehicle belongs to the same Operator and is `APPROVED`;
4. current mandatory vehicle documents/dates are valid;
5. neither has a live assignment.

A failure returns `409` with:
- `ASSIGNMENT_DRIVER_NOT_ELIGIBLE`;
- `ASSIGNMENT_VEHICLE_NOT_ELIGIBLE`;
- `ASSIGNMENT_NOT_ELIGIBLE`;
- or `ASSIGNMENT_CONFLICT`.

`errorSources` paths are `driver.<reasonCode>` and `vehicle.<reasonCode>`.

## 5. Reactivation requirements

`SUSPENDED -> ACTIVE` re-runs the full checks:

- Driver eligibility;
- Vehicle compliance;
- Operator association/licence;
- no conflict.

Failure is `409 ASSIGNMENT_REACTIVATION_BLOCKED` with reasons. The Driver is not automatically put
online.

## 6. Operational validity

`isOperationallyValid` and `invalidityReasons` are computed on every read. The stored row is not
changed.

Typical reasons:

| Code | Meaning |
|---|---|
| `ASSIGNMENT_NOT_ACTIVE` | Stored status is not `ACTIVE` |
| `ASSIGNMENT_SUSPENDED` | Suspended |
| `ASSIGNMENT_TERMINATED` / `_REPLACED` | Closed |
| `OPERATOR_MISSING` | No Operator |
| `OPERATOR_ASSOCIATION_SUSPENDED` | Association not usable |
| `VEHICLE_NOT_APPROVED` | Vehicle status not approved |
| `VEHICLE_INSURANCE_EXPIRED` | Insurance lapsed |
| `VEHICLE_INSPECTION_EXPIRED` | Inspection lapsed |
| `DRIVER_DOCUMENT_EXPIRED` | Driver document lapsed |
| `DRIVER_IMT_REGISTRATION_EXPIRED` | IMT registration lapsed, or its expiry is not verified |
| `DRIVER_GROUP_2_INVALID` | Group 2 certificate missing, unverified or expired |
| `DRIVER_CMTVDE_INVALID` | CMTVDE certificate missing, unverified or expired |
| `CRIMINAL_RECORD_CHECK_REQUIRED` | Criminal-record check not recorded, pending, rejected or lapsed |
| `OPERATOR_ASSOCIATION_TERMINATION_REQUESTED` | Association has a pending termination request (warning, not a blocker) |

## 7. Eligibility versus assignment

An `ACTIVE` assignment is necessary, not sufficient. Dispatch also needs:

- account `ACTIVE`;
- KYC `APPROVED`;
- valid Driver documents;
- live association and valid Operator licence;
- approved vehicle with valid documents;
- no active ride.

Use `GET /api/v1/drivers/me/eligibility` for the final answer. `isOperationallyValid` is a useful
badge but not a replacement for the full verdict.

## 8. Change/reassign

- Only `ACTIVE` can be changed.
- At least one of `driverProfileId` or `vehicleId` must be supplied.
- Same pair is `400 ASSIGNMENT_UNCHANGED`.
- Old row -> `REPLACED`; new row -> `ACTIVE`.
- The old Driver is switched offline when the Driver changes.
- Both audit rows are written in one transaction.

## 9. Suspension and termination

- Suspend: `ACTIVE -> SUSPENDED`, Driver offline, pair reserved.
- Reactivate: `SUSPENDED -> ACTIVE` after full checks.
- Terminate: `ACTIVE`/`SUSPENDED -> TERMINATED`, Driver offline, pair freed.

## 10. UI action rules

| Status | Operator actions | Admin actions |
|---|---|---|
| `ACTIVE` | Change, suspend, terminate, history | Read |
| `SUSPENDED` | Reactivate, terminate, history | Read |
| `TERMINATED` | Read/history | Read |
| `REPLACED` | Read chain/history | Read |
