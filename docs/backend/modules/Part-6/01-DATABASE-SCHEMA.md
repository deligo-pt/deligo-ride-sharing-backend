# Part 6 — Driver–Operator Association: Database Schema

**Module:** Driver–Operator Association  
**Branch:** `Mesbah---Part-6-Driver-Operator-Association`  
**Status:** Phase 1 (schema, migration, seed and API are delivered in later phases)

This document describes the database model that backs the Driver–Operator association lifecycle.
It is written for backend and frontend developers: it explains what every record means, which
statuses exist, and which rules the database enforces independently of the API.

---

## 1. Where the data lives

| Table | Purpose |
|---|---|
| `driver_operator_associations` | One row per Driver–Operator relationship (current and historical). |
| `driver_operator_association_history` | Append-only audit trail of every association action. |
| `operator_members` | Fleet Manager membership of an Operator, now with granted permissions. |

Related existing tables that are **not** changed by Part 6:

| Table | Relationship |
|---|---|
| `driver_profiles` | One association belongs to exactly one Driver profile. |
| `tvde_operators` | One association belongs to exactly one Operator. |
| `users` | Records who requested, approved, suspended, terminated or confirmed. |
| `driver_vehicle_assignments` | Deliberately separate from associations. Ending an association never edits or deletes an assignment. |

```text
users (DRIVER) 1──1 driver_profiles 1──* driver_operator_associations *──1 tvde_operators 1──1 users (TVDE_OPERATOR)
                                                   │
                                                   └──* driver_operator_association_history
tvde_operators 1──* operator_members *──1 users (FLEET_MANAGER)
```

Every association links **one Driver profile to one Operator**. There is no many-to-many link table.

---

## 2. Enums

### 2.1 `DriverOperatorAssociationStatus`

| Value | Meaning | Live for dispatch? |
|---|---|---|
| `PENDING` | **Legacy only.** Written before Part 6; the migration maps it to `PENDING_ACCEPTANCE` or `PENDING_REVIEW`. New code never writes it. | No |
| `INVITED` | Operator/Fleet Manager created the invitation; the invitation notification has not been stored yet. It normally moves to `PENDING_ACCEPTANCE` in the same request. | No |
| `PENDING_ACCEPTANCE` | Invitation delivered; waiting for the Driver to accept or reject. | No |
| `PENDING_REVIEW` | The Driver accepted (consent recorded) and the Operator must confirm, **or** the Driver submitted a request that the Operator must review. | No |
| `ACTIVE` | Both parties agreed and all activation checks passed. | Yes |
| `SUSPENDED` | Temporarily disabled by the Operator or an admin. The relationship and history remain. | No |
| `REJECTED` | Invitation or request was rejected. Closed. | No |
| `TERMINATION_REQUESTED` | One party asked to end the association; final confirmation is pending. Still operational. | Yes |
| `TERMINATED` | Association ended. Closed. Driver account and profile are untouched. | No |

### 2.2 `AssociationInitiator`

`DRIVER` or `OPERATOR`. Who created the association record.

### 2.3 `AssociationParty`

`DRIVER` or `OPERATOR`. Which side made a termination request. Used with
`terminationRequestedByParty`.

### 2.4 `AssociationContractType`

`EMPLOYMENT`, `SERVICE_PROVISION`, `PARTNERSHIP`, `OTHER`.

### 2.5 `AssociationContractStatus`

`NOT_PROVIDED`, `DRAFT`, `PENDING_SIGNATURE`, `SIGNED`, `ACTIVE`, `EXPIRED`, `TERMINATED`.

A new association must have a signed contract before it can become `ACTIVE`
(configurable; existing legacy ACTIVE rows are exempt).

### 2.6 `AssociationHistoryAction`

`REQUESTED`, `INVITED`, `NOTIFICATION_SENT`, `ACCEPTED`, `REJECTED`, `OPERATOR_APPROVED`,
`CONFIRMED`, `CONTRACT_UPDATED`, `SUSPENDED`, `REINSTATED`, `TERMINATION_REQUESTED`,
`TERMINATION_CONFIRMED`, `TERMINATION_DECLINED`, `TERMINATED`, `EXPIRED`.

`REQUESTED` is used when a Driver creates a request; `OPERATOR_APPROVED` is used when the Operator
approves a Driver-initiated request and the Driver must still accept the final contract.

### 2.7 `FleetManagerPermission`

`DRIVER_VIEW`, `DRIVER_INVITE`, `ASSOCIATION_REVIEW`, `ASSOCIATION_SUSPEND`,
`ASSOCIATION_REINSTATE`, `ASSOCIATION_TERMINATE`, `ASSOCIATION_TERMINATION_CONFIRM`.

The Operator owner implicitly holds all permissions. A Fleet Manager holds only the permissions
stored in `operator_members.permissions`. An empty array means no access.

---

## 3. `driver_operator_associations`

### 3.1 Identity and links

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `driverProfileId` | `TEXT` | Required. FK → `driver_profiles.id`, `ON DELETE RESTRICT`. |
| `tvdeOperatorId` | `TEXT` | Required. FK → `tvde_operators.id`, `ON DELETE RESTRICT`. |
| `status` | enum | Default `PENDING_ACCEPTANCE`. |
| `initiatedBy` | enum | Required: `DRIVER` or `OPERATOR`. |
| `requestedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. The user who created the record. |
| `requestedAt` | `TIMESTAMP` | Default now. |

### 3.2 Consent and approval

| Column | Type | Notes |
|---|---|---|
| `driverConsentAt` | `TIMESTAMP?` | Set when the Driver accepts. Required for `ACTIVE`. |
| `operatorApprovedAt` | `TIMESTAMP?` | Set when the Operator confirms. Required for `ACTIVE`. |
| `operatorApprovedById` | `TEXT?` | FK → `users.id`. Owner or authorised Fleet Manager. |
| `activatedAt` | `TIMESTAMP?` | Set when the association becomes `ACTIVE`. |

### 3.3 Suspension

| Column | Type | Notes |
|---|---|---|
| `suspendedAt` | `TIMESTAMP?` | When the current/last suspension started. |
| `suspendedById` | `TEXT?` | FK → `users.id`. |
| `suspensionReason` | `TEXT?` | Required by the API for suspension. |
| `previousStatus` | enum? | Live status to restore when a suspension is lifted or a termination request is declined. |

### 3.4 Rejection

| Column | Type | Notes |
|---|---|---|
| `rejectedAt` | `TIMESTAMP?` | |
| `rejectionReason` | `TEXT?` | |

### 3.5 Contract

| Column | Type | Notes |
|---|---|---|
| `contractType` | enum? | `AssociationContractType`. |
| `contractReference` | `TEXT?` | Contract number/reference. Required for a signed contract. |
| `contractStartDate` | `TIMESTAMP?` | |
| `contractEndDate` | `TIMESTAMP?` | Nullable (open-ended). If set, must be after the start date. |
| `contractDocumentUrl` | `TEXT?` | URL returned by `POST /upload` with `folder=association-contracts`. |
| `contractStatus` | enum | Default `NOT_PROVIDED`. |
| `contractSignedAt` | `TIMESTAMP?` | Required when `contractStatus = SIGNED`. |
| `contractVersion` | `INT` | Default `1`; incremented on each contract change. |

Contract editing rules (enforced by the API):

- Editable by the Operator/Fleet Manager while the Driver has not consented.
- Editing the contract before activation clears `driverConsentAt` and returns the association to
  `PENDING_ACCEPTANCE`, so the Driver consents to the current contract.
- Frozen once `ACTIVE`. A new contract requires termination and a new association.

### 3.6 Termination request

| Column | Type | Notes |
|---|---|---|
| `terminationRequestedAt` | `TIMESTAMP?` | Required while status is `TERMINATION_REQUESTED`. |
| `terminationRequestedById` | `TEXT?` | FK → `users.id`. |
| `terminationRequestedBy` | relation | |
| `terminationRequestedByParty` | enum? | `DRIVER` or `OPERATOR`. Required in `TERMINATION_REQUESTED`. |
| `terminationRequestReason` | `TEXT?` | |
| `terminationConfirmedAt` | `TIMESTAMP?` | When the other party confirmed. |
| `terminationConfirmedById` | `TEXT?` | FK → `users.id`. |
| `terminationRejectedAt` | `TIMESTAMP?` | When the request was declined. |
| `terminationRejectionReason` | `TEXT?` | |
| `terminatedAt` | `TIMESTAMP?` | Final termination. |
| `terminatedById` | `TEXT?` | FK → `users.id`. |
| `terminationReason` | `TEXT?` | Final reason. |

### 3.7 Timestamps

`createdAt` (default now) and `updatedAt` (auto-updated).

### 3.8 Indexes and constraints

| Name | Definition | Purpose |
|---|---|---|
| `driver_operator_associations_pkey` | `id` | Primary key. |
| `driver_operator_associations_driverProfileId_status_idx` | `(driverProfileId, status)` | Driver lookups. |
| `driver_operator_associations_tvdeOperatorId_status_idx` | `(tvdeOperatorId, status)` | Operator lookups. |
| `driver_operator_associations_driverProfileId_live_key` | **partial unique** on `driverProfileId` where status in `ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED` | A Driver has at most one live association. |
| `driver_operator_associations_driver_operator_pending_key` | **partial unique** on `(driverProfileId, tvdeOperatorId)` where status in `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW` | At most one open request per Driver+Operator. |
| `driver_operator_associations_active_needs_consent_chk` | `status <> ACTIVE OR (driverConsentAt IS NOT NULL AND operatorApprovedAt IS NOT NULL)` | No activation without both consents. |
| `driver_operator_associations_termination_request_chk` | `status <> TERMINATION_REQUESTED OR (terminationRequestedAt IS NOT NULL AND terminationRequestedByParty IS NOT NULL)` | A pending termination is always attributable. |
| `driver_operator_associations_signed_contract_chk` | `contractStatus <> SIGNED OR (contractSignedAt IS NOT NULL AND contractReference IS NOT NULL)` | A signed contract always has a reference and signing time. |

> **Frontend note:** a Driver can have open invitations from different Operators at the same time,
> but only **one** live association overall. Attempting a second live association returns
> `409 CONFLICT`.

---

## 4. `driver_operator_association_history`

Append-only audit trail. One row is written in the same transaction as every association change.

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `associationId` | `TEXT` | FK → `driver_operator_associations.id`, `ON DELETE CASCADE`. |
| `action` | enum | `AssociationHistoryAction`. |
| `fromStatus` | enum? | Status before the action. |
| `toStatus` | enum? | Status after the action. |
| `actorId` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. Null for system actions. |
| `actorRole` | `TEXT?` | Role at the time of the action (e.g. `TVDE_OPERATOR`, `FLEET_MANAGER`, `DRIVER`, `ADMIN`, `SYSTEM`). |
| `reason` | `TEXT?` | Rejection, suspension, termination or contract-change reason. |
| `metadata` | `JSONB?` | Structured context. Never contains secrets. |
| `createdAt` | `TIMESTAMP` | Default now. |

Index: `(associationId, createdAt)`.

History is readable by the Driver, the Operator/Fleet Manager (with permission) and admins. It is
never updated or deleted by the application.

---

## 5. `operator_members.permissions`

Part 6 adds one column:

| Column | Type | Default |
|---|---|---|
| `permissions` | `FleetManagerPermission[]` | `{}` (empty array) |

The membership lifecycle (`PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED`) is unchanged. Only an
`ACTIVE` membership under an `APPROVED` Operator gives access. The Operator owner grants and
revokes permissions through the owner-only endpoints documented in the API phase.

---

## 6. Legacy data and migration

Migration `20261206115518_driver_operator_association_lifecycle` adds the new enum values,
columns, permission field and history table.

Migration `20261206115600_driver_operator_association_backfill`:

1. Maps every legacy `PENDING` association:
   - `initiatedBy = OPERATOR` → `PENDING_ACCEPTANCE`
   - `initiatedBy = DRIVER` → `PENDING_REVIEW`
2. Rebuilds the two partial unique indexes to include the new open/live statuses.
3. Adds the termination-request and signed-contract check constraints.

Migration `20261206122530_association_history_requested_actions` adds the `REQUESTED` and
`OPERATOR_APPROVED` history actions used by the Driver-initiated flow.

Migration `20261206150000_association_permissions_not_null` backfills any NULL permission array and
makes `operator_members.permissions` `NOT NULL` (it defaults to an empty array).

Existing `ACTIVE` associations are **not** modified and need no contract data. They remain valid
and dispatchable according to the existing eligibility rules.

The `PENDING` enum value is kept in the database to make the migration reversible and safe. It is
documented as legacy and is never written by the API.

---

## 7. Operational validity

Association status and Operator validity are separate:

- The stored association status is the contractual state.
- `operatorOperational` (computed by the API) is `true` only when the Operator is `APPROVED` and its
  IMT licence is valid.

An `ACTIVE` association with a suspended Operator, or with an expired licence, still reads
`ACTIVE` in the database. The API exposes `operatorOperational: false` and the existing
Driver-eligibility service blocks dispatch with `OPERATOR_SUSPENDED`,
`OPERATOR_NOT_APPROVED`, `OPERATOR_LICENCE_EXPIRED` or `OPERATOR_LICENCE_EXPIRY_MISSING`.

Part 6 does **not** mass-update association rows when an Operator is suspended. This keeps the
contractual history truthful and avoids writing thousands of status changes. Admin force-suspend
remains available for individual associations.

---

## 8. Driver–Vehicle assignment is separate

`driver_vehicle_assignments` is untouched. Terminating or suspending an association does not
delete, terminate or reassign a vehicle. The Driver keeps their vehicle record and assignment
history; ride eligibility simply fails until a valid association exists again.
