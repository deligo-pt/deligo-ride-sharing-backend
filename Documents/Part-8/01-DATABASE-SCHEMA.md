# Part 8 — Database Schema

**Module:** Driver–Vehicle Assignment  
**Tables:** `driver_vehicle_assignments`, `driver_vehicle_assignment_history`  
**Migrations:** `20261209090000_part8_driver_vehicle_assignment`,
`20261209091000_part8_driver_vehicle_assignment_invariants`,
`20261209120000_part8_assignment_api_audit`

---

## 1. Where the data lives

| Table | Purpose |
|---|---|
| `driver_vehicle_assignments` | One row per assignment, current or historical. |
| `driver_vehicle_assignment_history` | Append-only audit trail of every assignment change. |
| `driver_profiles` | The Driver side of the assignment. |
| `vehicles` | The Vehicle side of the assignment. |
| `tvde_operators` | The Operator scope. |
| `users` | Records who assigned, suspended or terminated. |
| `operator_members.permissions` | Fleet Manager assignment permissions. |

```text
driver_profiles 1 ──* driver_vehicle_assignments *── 1 vehicles
                                      │
                                      ├──* driver_vehicle_assignment_history
                                      │
                                      └──* tvde_operators
```

---

## 2. Enums

### 2.1 `DriverVehicleAssignmentStatus`

| Value | Meaning | Live for conflict checks? |
|---|---|---|
| `PENDING` | Legacy pre-Part-8 value. Kept for existing rows; never written by Part 8. | No |
| `ACTIVE` | Current assignment. Default for new Part 8 assignments. | Yes |
| `SUSPENDED` | Temporarily paused. Still reserves the Driver/Vehicle pair. | Yes |
| `TERMINATED` | Ended without a successor. | No |
| `REPLACED` | Ended because a newer assignment took over. Linked through `previousAssignmentId`. | No |

### 2.2 `DriverVehicleAssignmentAction`

`CREATED`, `REPLACED`, `SUSPENDED`, `REACTIVATED`, `TERMINATED`.

### 2.3 Fleet Manager permissions

`ASSIGNMENT_VIEW`, `ASSIGNMENT_CREATE`, `ASSIGNMENT_UPDATE`, `ASSIGNMENT_SUSPEND`,
`ASSIGNMENT_REACTIVATE`, `ASSIGNMENT_TERMINATE`.

---

## 3. `driver_vehicle_assignments`

### 3.1 Identity and relations

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `driverProfileId` | `TEXT` | FK → `driver_profiles.id`, `ON DELETE RESTRICT`. Part 8 `driverId`. |
| `vehicleId` | `TEXT` | FK → `vehicles.id`, `ON DELETE RESTRICT`. |
| `tvdeOperatorId` | `TEXT?` | FK → `tvde_operators.id`, `ON DELETE RESTRICT`. Part 8 `operatorId`. Nullable only for legacy rows; new assignments must set it. |

### 3.2 Lifecycle

| Column | Type | Notes |
|---|---|---|
| `status` | enum | Default `ACTIVE`. |
| `activatedAt` | `TIMESTAMP?` | Set on creation/reactivation. |

### 3.3 Creation metadata

| Column | Type | Notes |
|---|---|---|
| `assignedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `assignedAt` | `TIMESTAMP` | Default now. |
| `notes` | `TEXT?` | Free-text assignment notes. |

### 3.4 Suspension

| Column | Type | Notes |
|---|---|---|
| `suspendedAt` | `TIMESTAMP?` | |
| `suspendedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `suspensionReason` | `TEXT?` | Required by the API and the DB check when `SUSPENDED`. |

### 3.5 Termination / replacement

| Column | Type | Notes |
|---|---|---|
| `terminatedAt` | `TIMESTAMP?` | |
| `terminatedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `terminationReason` | `TEXT?` | Required by the DB check for `TERMINATED` and `REPLACED`. |
| `previousAssignmentId` | `TEXT?` | Unique self-FK; the assignment this row replaced. |
| `replacedByAssignment` | relation | Reverse self-relation; exposes the successor and its id. |

### 3.6 Timestamps

`createdAt` (default now), `updatedAt` (auto-updated).

### 3.7 Indexes and constraints

| Name | Definition | Purpose |
|---|---|---|
| `driver_vehicle_assignments_driverProfileId_live_key` | partial unique on `driverProfileId` where `status IN ('ACTIVE','SUSPENDED')` | One live Vehicle per Driver. |
| `driver_vehicle_assignments_vehicleId_live_key` | partial unique on `vehicleId` where `status IN ('ACTIVE','SUSPENDED')` | One live Driver per Vehicle. |
| `driver_vehicle_assignments_previousAssignmentId_key` | unique on `previousAssignmentId` | One direct successor per historical row. |
| `driver_vehicle_assignments_driverProfileId_status_idx` | `(driverProfileId, status)` | Driver lookups. |
| `driver_vehicle_assignments_vehicleId_status_idx` | `(vehicleId, status)` | Vehicle lookups. |
| `driver_vehicle_assignments_tvdeOperatorId_status_idx` | `(tvdeOperatorId, status)` | Operator lookups. |
| `driver_vehicle_assignments_suspension_chk` | `SUSPENDED` requires `suspendedAt` + `suspensionReason` | Auditable suspension. |
| `driver_vehicle_assignments_closure_chk` | `TERMINATED`/`REPLACED` require `terminatedAt` + `terminationReason` | Auditable closure. |
| `driver_vehicle_assignments_replacement_chain_chk` | `previousAssignmentId <> id` | No self-replacement. |

> **Conflict rule:** a Driver cannot hold two simultaneous live assignments and a Vehicle cannot
> be assigned to two Drivers simultaneously. `SUSPENDED` counts as live until it is reactivated or
> terminated. Only `ACTIVE` makes a Driver dispatch-eligible.

---

## 4. `driver_vehicle_assignment_history`

Append-only. One row is written in the same transaction as each assignment change.

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `assignmentId` | `TEXT` | FK → `driver_vehicle_assignments.id`, `ON DELETE CASCADE`. |
| `action` | enum | `CREATED`, `REPLACED`, `SUSPENDED`, `REACTIVATED`, `TERMINATED`. |
| `fromStatus` | enum? | Previous status. |
| `toStatus` | enum? | New status. |
| `actorId` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `actorRole` | `TEXT?` | Role held at the time (`TVDE_OPERATOR`, `FLEET_MANAGER`). |
| `reason` | `TEXT?` | Suspension, termination or change reason. |
| `metadata` | `JSONB?` | Before/after context, assignment chain ids and other structured data. |
| `createdAt` | `TIMESTAMP` | Default now. |

Index: `(assignmentId, createdAt)`. The API never updates or deletes history rows.

---

## 5. Migration notes

1. `20261209090000_part8_driver_vehicle_assignment` adds the new statuses, Operator relation,
   suspension fields, change-chain link and defaults new assignments to `ACTIVE`.
2. `20261209091000_part8_driver_vehicle_assignment_invariants` backfills the Operator from the
   Vehicle, replaces the ACTIVE-only conflict indexes with live-status indexes, and adds the
   suspension/closure/replacement checks.
3. `20261209120000_part8_assignment_api_audit` adds the six Fleet Manager permissions and the
   append-only history table.

The split is intentional: PostgreSQL cannot use a new enum value in the same transaction that
adds it.
