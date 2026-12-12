# Part 8 — Driver-Vehicle Assignment Workflow

> Derived from `src/modules/assignment/*`, `src/modules/assignment/assignment.eligibility.ts`,
> and `prisma/schema/assignments.prisma`.

## Purpose & Scope

Connect a Driver to an approved, compliant Vehicle belonging to the same Operator. Assignment is
separate from association (Part 6) and vehicle approval (Part 7). The assignment process validates
Driver eligibility, Operator relationships, and Vehicle compliance before creating an assignment, and
preserves a complete, non-overwriting history.

## Actors & Roles

| Actor | Role |
|---|---|
| `TVDE_OPERATOR` (owner) | Creates/changes/suspends/reactivates/terminates assignments. |
| `FLEET_MANAGER` | Same within Operator scope + granted permissions. |
| `ADMIN` / `SUPER_ADMIN` | Read-only oversight. |

## Preconditions

- Driver has an `ACTIVE` association with the Operator (a pending `TERMINATION_REQUESTED` is a
  warning, not a blocker, matching the association lifecycle).
- Vehicle is `APPROVED`, belongs to the same Operator, and has valid insurance/inspection/
  registration/TVDE evidence.

## Step-by-Step Flow

```
GET  /operator/assignments/eligible-drivers  → candidate Drivers (scoped, no live assignment)
GET  /operator/assignments/eligible-vehicles → candidate Vehicles (APPROVED + compliant)
POST /operator/assignments/                  → create (validates, then ACTIVE)
GET  /operator/assignments/:id               → detail + operational validity
GET  /operator/assignments/:id/history       → history
POST /operator/assignments/:id/change        → replace (old → REPLACED, new row links previousAssignmentId)
PATCH /operator/assignments/:id/suspend      → SUSPENDED
PATCH /operator/assignments/:id/reactivate   → re-validate then ACTIVE
PATCH /operator/assignments/:id/terminate    → TERMINATED (reason)
```

### Pre-assignment Driver validation

Active association (same Operator) · account role/status · KYC `APPROVED` · driving-licence number +
valid licence · IMT/CMTVDE registration number + **valid (non-expired)** registration · criminal-record
compliance (where required) · mandatory documents verified and not expired.

### Pre-assignment Vehicle validation

`APPROVED` status (no suspension/deactivation) · belongs to the Operator · mandatory documents
verified · insurance/inspection/registration/TVDE dates valid.

## State Transitions

`ACTIVE` · `SUSPENDED` (restorable) · `TERMINATED` · `REPLACED` (legacy `PENDING` never written).

Conflict rule (partial unique indexes): a Driver and a Vehicle each have at most **one** live
assignment (`ACTIVE`/`SUSPENDED`), so neither can be assigned twice simultaneously.

## Side Effects / Hooks / Redis & Audit

- **History:** `DriverVehicleAssignmentHistory` append-only rows (CREATED/REPLACED/SUSPENDED/
  REACTIVATED/TERMINATED) with actor + actorRole + reason + metadata.
- **Eligibility recalc:** create/change/suspend/reactivate/terminate call
  `observeDriverByProfileId(..., 'ASSIGNMENT_CHANGE')`; a terminated/invalid assignment makes the
  Driver non-dispatchable and clears Redis availability.
- **Operational validity** is re-evaluated on read (association, operator, vehicle, assignment state)
  and exposed as `isOperationallyValid` + `invalidityReasons` without rewriting the row.

## Failure & Edge-Case Handling

- Unapproved/non-compliant vehicle, expired documents, driver not associated, or vehicle from another
  Operator → refused (404/409).
- Duplicate live assignment → `409 ASSIGNMENT_CONFLICT` (friendly check + partial-index backstop).
- Change preserves the previous row (`REPLACED`) and links the successor; history is never overwritten.
- Terminating an assignment never deletes the Driver or Vehicle records; both become available again.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET | `/api/v1/operator/assignments/eligible-drivers`, `/eligible-vehicles`, `/history`, `/` | TVDE_OPERATOR, FLEET_MANAGER |
| POST | `/api/v1/operator/assignments/`, `/:id/change` | TVDE_OPERATOR, FLEET_MANAGER |
| GET | `/api/v1/operator/assignments/:id`, `/:id/history` | TVDE_OPERATOR, FLEET_MANAGER |
| PATCH | `/api/v1/operator/assignments/:id/{suspend,reactivate,terminate}` | TVDE_OPERATOR, FLEET_MANAGER |
| GET | `/api/v1/admin/assignments/`, `/history`, `/:id`, `/:id/history` | ADMIN |
