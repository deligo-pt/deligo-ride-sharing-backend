# Part 8 — Workflows

## 1. Status lifecycle

```text
                 create
                   │
                   ▼
                ACTIVE ──suspend──▶ SUSPENDED ──reactivate──▶ ACTIVE
                   │                     │
                   │ change              │ terminate
                   ▼                     ▼
                REPLACED             TERMINATED
                   │
                   └── new ACTIVE assignment linked by previousAssignmentId
```

`PENDING` is legacy and never written by Part 8.

## 2. Pre-assignment checks

Before creating or reactivating an assignment, the service verifies:

1. Operator is `APPROVED`.
2. Driver account is active, not deleted and role `DRIVER`.
3. Driver profile is not deleted and KYC is `APPROVED`.
4. Mandatory Driver documents are verified; versioned records or the legacy KYC row are supported.
5. Driving licence is valid.
6. IMT/CMTVDE registration number is present.
7. Driver has an `ACTIVE` association with the target Operator.
8. Vehicle belongs to the same Operator and is `APPROVED`.
9. Registration, insurance, inspection and applicable TVDE evidence are current and verified.
10. Vehicle-level expiry dates are in the future.
11. Neither Driver nor Vehicle has a live assignment (excluding the row being changed/reactivated).

## 3. Create

**Who:** Operator owner or Fleet Manager with `ASSIGNMENT_CREATE`.

`POST /operator/assignments` with the Driver profile and Vehicle.

1. Validate access and Operator approval.
2. Run the validation engine and conflict check inside one transaction.
3. Create an `ACTIVE` assignment with `assignedById`, `assignedAt`, `activatedAt` and `notes`.
4. Append a `CREATED` history row.
5. Return the assignment with `isOperationallyValid`.

## 4. Change / reassignment

**Who:** Operator owner or Fleet Manager with `ASSIGNMENT_UPDATE`.

`POST /operator/assignments/:id/change`.

1. Load the assignment scoped to the Operator; it must be `ACTIVE`.
2. Resolve the replacement Driver and/or Vehicle.
3. Run all validation and conflict checks, excluding the current assignment.
4. In one transaction:
   - update the old row to `REPLACED` with reason/actor/timestamp;
   - create the new `ACTIVE` row with `previousAssignmentId = old.id`;
   - switch the old Driver offline if the Driver changed;
   - write `REPLACED` and `CREATED` audit rows with before/after metadata.
5. Return the new assignment.

The old row is never overwritten with the new Driver/Vehicle — it remains a complete historical
record.

## 5. Suspend

**Who:** Operator owner or Fleet Manager with `ASSIGNMENT_SUSPEND`.

1. Only `ACTIVE` can be suspended.
2. Set `SUSPENDED`, `suspendedAt`, `suspendedById`, `suspensionReason`.
3. Switch the Driver offline.
4. Append a `SUSPENDED` history row.

A suspended assignment still blocks another assignment for the same Driver or Vehicle.

## 6. Reactivate

**Who:** Operator owner or Fleet Manager with `ASSIGNMENT_REACTIVATE`.

1. Only `SUSPENDED` can be reactivated.
2. Re-run all pre-assignment checks and conflict checks, excluding this assignment.
3. Set `ACTIVE`, refresh `activatedAt`, clear suspension fields.
4. Append a `REACTIVATED` history row.
5. Do not put the Driver online automatically.

## 7. Terminate

**Who:** Operator owner or Fleet Manager with `ASSIGNMENT_TERMINATE`.

1. `ACTIVE` or `SUSPENDED` can be terminated.
2. Set `TERMINATED`, `terminatedAt`, `terminatedById`, `terminationReason`.
3. Switch the Driver offline.
4. Append a `TERMINATED` history row.
5. Driver and Vehicle become available for another assignment if they still pass validation.

## 8. Operational validity

`isOperationallyValid` is computed on every read, not stored.

A stored `ACTIVE` assignment becomes invalid if:

- the Driver’s association is no longer `ACTIVE`;
- the Operator becomes unapproved/suspended or its licence expires;
- Driver KYC/documents/licence expire or are rejected;
- the Vehicle is suspended, deactivated, expired or non-compliant;
- any mandatory vehicle document/date expires.

`invalidityReasons[]` returns stable codes and human-readable messages. The assignment row is not
rewritten by a read.

## 9. Audit trail

Every transition writes a history row in the same transaction. The history records the actor,
role, timestamp, reason, from/to status and structured metadata. `REPLACED` metadata includes
before/after Driver and Vehicle ids and the successor assignment id.

## 10. Relationship to Parts 6 and 7

- An association does not create an assignment.
- Terminating an association does not delete or terminate the vehicle assignment.
- Suspending/deactivating/expiring a vehicle does not delete the assignment; it makes it
  operationally invalid.
- Ride eligibility still requires an active association, approved KYC/documents, a compliant
  vehicle and an `ACTIVE` assignment.
