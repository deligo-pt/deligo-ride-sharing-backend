# Part 7 — Vehicle Management: Database Schema

**Module:** Vehicle Management  
**Branch:** `Mesbah---Part-6-Driver-Operator-Association`  
**Status:** Phase 1 (schema, migrations and legacy backfill delivered)

This document describes the database model that backs the Part 7 vehicle lifecycle. It explains
what every record means, which statuses exist, and which rules the database enforces independently
of the API.

---

## 1. Where the data lives

| Table | Purpose |
|---|---|
| `vehicles` | The vehicle record: identity, registration, insurance, inspection, TVDE data and lifecycle status. |
| `vehicle_documents` | One row per document version, with its own verification status and expiry date. |
| `vehicle_history` | Append-only audit trail of vehicle and document actions. |
| `operator_members.permissions` | Fleet Manager permissions, extended with vehicle permissions. |
| `driver_vehicle_assignments` | Unchanged. Assignment remains separate from vehicle registration and approval. |

```text
users (TVDE_OPERATOR) 1──1 tvde_operators 1──* vehicles
                                              │
                                              ├──* vehicle_documents
                                              ├──* vehicle_history
                                              └──* driver_vehicle_assignments *──1 driver_profiles
tvde_operators 1──* operator_members *──1 users (FLEET_MANAGER)
```

A Vehicle belongs to one Operator. It may have many document versions over time and many history
rows. It is never deleted by the API when suspended or deactivated.

---

## 2. Status and enums

### 2.1 `VehicleApprovalStatus`

Stored in `vehicles.approvalStatus` for backward compatibility. API responses expose it as both
`status` and `approvalStatus`.

| Value | Meaning |
|---|---|
| `DRAFT` | Created by an Operator/Fleet Manager but not submitted yet. Editable. |
| `PENDING_REVIEW` | Submitted and waiting for an Administrator. |
| `APPROVED` | Verified and operationally valid. |
| `REJECTED` | Declined by an Administrator. A reason is stored. Editable and resubmittable. |
| `EXPIRED` | A mandatory document or expiry date has lapsed. Eligible for renewal and resubmission. |
| `SUSPENDED` | Temporarily withdrawn. History and assignment remain. |
| `DEACTIVATED` | Removed from active operations. History and assignment remain. |

`previousStatus` keeps the status to restore when a suspension is lifted.

### 2.2 `VehicleDocumentCategory`

| Value | Meaning |
|---|---|
| `VEHICLE_REGISTRATION_CERTIFICATE` | Vehicle registration document. |
| `INSURANCE_CERTIFICATE` | Insurance certificate. |
| `PERIODIC_INSPECTION_CERTIFICATE` | Periodic/extraordinary inspection certificate. |
| `TVDE_REGISTRATION_EVIDENCE` | Evidence of applicable TVDE/IMT vehicle registration. |
| `OTHER` | Another legally required vehicle document. `label` describes it. |

### 2.3 `VehicleInspectionType`

`PERIODIC`, `EXTRAORDINARY`, `INITIAL`, `OTHER`.

### 2.4 `DocumentVerificationStatus`

This is the existing enum, reused unchanged:

`SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`,
`SUPERSEDED`

There is no `IRED` value. The earlier draft typo meant `VERIFIED`.

### 2.5 `VehicleHistoryAction`

`CREATED`, `UPDATED`, `SUBMITTED`, `RESUBMITTED`, `DOCUMENT_ADDED`, `DOCUMENT_REPLACED`,
`DOCUMENT_UNDER_REVIEW`, `DOCUMENT_VERIFIED`, `DOCUMENT_REJECTED`, `DOCUMENT_EXPIRED`,
`APPROVED`, `REJECTED`, `SUSPENDED`, `REINSTATED`, `DEACTIVATED`, `REACTIVATED`, `EXPIRED`.

### 2.6 `FleetManagerPermission`

Part 7 adds:

`VEHICLE_VIEW`, `VEHICLE_CREATE`, `VEHICLE_UPDATE`, `VEHICLE_DOCUMENT_MANAGE`,
`VEHICLE_SUSPEND`, `VEHICLE_DEACTIVATE`

The Operator owner implicitly holds every permission. A Fleet Manager holds only the permissions
stored in `operator_members.permissions`.

---

## 3. `vehicles`

### 3.1 Identity and ownership

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `tvdeOperatorId` | `TEXT?` | FK → `tvde_operators.id`, `ON DELETE RESTRICT`. Nullable only for legacy rows. New vehicles require an approved Operator. |
| `vehicleClass` | enum | `ECONOMY`, `COMFORT`, `PREMIUM`. |
| `vehicleType` | enum | `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck`. Serves as the vehicle category. |
| `brand` | `TEXT` | Make. Returned as `brand` and `make`. |
| `model` | `TEXT` | Model. |
| `year` | `INT` | Manufacturing year. |
| `color` | `TEXT` | Colour. |
| `licensePlate` | `TEXT` | Globally unique. Returned as `licensePlate` and `registrationPlate`. |
| `capacity` | `INT` | Default 4. Returned as `capacity` and `passengerCapacity`. |
| `vin` | `TEXT?` | Optional. Globally unique when present. |

### 3.2 Registration

| Column | Type | Notes |
|---|---|---|
| `registrationNumber` | `TEXT?` | Registration document number. |
| `registrationAuthority` | `TEXT?` | Issuing authority. |
| `registrationDate` | `TIMESTAMP?` | Registration date. |
| `registrationDocumentUrl` | `TEXT?` | Legacy/denormalised current registration document URL. |
| `registrationExpiryDate` | `TIMESTAMP?` | Registration validity. |

### 3.3 Insurance

| Column | Type | Notes |
|---|---|---|
| `insuranceProvider` | `TEXT?` | Insurance company. |
| `insurancePolicyNumber` | `TEXT?` | Policy number. |
| `insuranceStartDate` | `TIMESTAMP?` | Cover start. |
| `insuranceDocumentUrl` | `TEXT?` | Legacy/denormalised current insurance document URL. |
| `insuranceExpiryDate` | `TIMESTAMP?` | Cover expiry. |

### 3.4 Inspection

| Column | Type | Notes |
|---|---|---|
| `inspectionType` | `VehicleInspectionType?` | Type of inspection. |
| `inspectionDate` | `TIMESTAMP?` | Date performed. |
| `inspectionExpiryDate` | `TIMESTAMP?` | Validity expiry. |
| `inspectionDocumentUrl` | `TEXT?` | Denormalised current inspection document URL. |

### 3.5 TVDE / IMT registration

| Column | Type | Notes |
|---|---|---|
| `imtRegistrationNumber` | `TEXT?` | Vehicle-specific IMT registration, where applicable. |
| `imtRegistrationDate` | `TIMESTAMP?` | IMT registration date. |
| `tvdeRegistrationNumber` | `TEXT?` | TVDE vehicle registration number. |
| `tvdeRegistrationDate` | `TIMESTAMP?` | TVDE registration date. |
| `tvdeRegistrationExpiryDate` | `TIMESTAMP?` | Validity expiry. |
| `tvdeRegistrationEvidenceUrl` | `TEXT?` | Denormalised current evidence URL. |

### 3.6 Lifecycle

| Column | Type | Notes |
|---|---|---|
| `approvalStatus` | enum | Default `PENDING_REVIEW`; API-created vehicles start in `DRAFT`. |
| `previousStatus` | enum? | Status to restore after a suspension. |
| `adminNote` | `TEXT?` | Legacy review note. |
| `rejectionReason` | `TEXT?` | Mandatory rejection reason. |
| `suspensionReason` | `TEXT?` | Mandatory suspension reason. |
| `deactivationReason` | `TEXT?` | Mandatory deactivation reason. |
| `submittedAt` | `TIMESTAMP?` | Last submission for review. |
| `reviewedAt` | `TIMESTAMP?` | Last review decision. |
| `approvedAt` | `TIMESTAMP?` | Last approval. |
| `suspendedAt` | `TIMESTAMP?` | Last suspension. |
| `deactivatedAt` | `TIMESTAMP?` | Last deactivation. |
| `expiredAt` | `TIMESTAMP?` | Last automatic expiry. |

### 3.7 Actors and relations

| Column / relation | Notes |
|---|---|
| `createdById` → `users.id` | Who created the vehicle. `ON DELETE SET NULL`. |
| `reviewedById` → `users.id` | Admin who made the last review decision. `ON DELETE SET NULL`. |
| `documents` | `VehicleDocument[]`. |
| `history` | `VehicleHistory[]`. |
| `assignments` | `DriverVehicleAssignment[]`, unchanged. |

### 3.8 Indexes

- `(tvdeOperatorId, approvalStatus)`
- `(approvalStatus, insuranceExpiryDate)`
- `(approvalStatus, inspectionExpiryDate)`
- `(approvalStatus, registrationExpiryDate)`
- unique `vin`

---

## 4. `vehicle_documents`

One row per document version.

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `vehicleId` | `TEXT` | FK → `vehicles.id`, `ON DELETE RESTRICT`. |
| `category` | enum | Document category. |
| `label` | `TEXT?` | Required by the API for `OTHER`. |
| `documentNumber` | `TEXT?` | Document/policy number. |
| `fileUrl` | `TEXT` | URL returned by `POST /upload` with folder `vehicle-documents`. |
| `issuedAt` | `TIMESTAMP?` | Issue date. |
| `expiresAt` | `TIMESTAMP?` | Expiry date. |
| `version` | `INT` | Starts at 1 and increments per category. |
| `isCurrent` | `BOOLEAN` | At most one current row per `(vehicleId, category)`. |
| `status` | `DocumentVerificationStatus` | Default `SUBMITTED`. |
| `uploadedById` | `TEXT` | FK → `users.id`, `ON DELETE RESTRICT`. |
| `submittedAt` | `TIMESTAMP` | Default now. |
| `reviewedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `reviewedAt` | `TIMESTAMP?` | Review time. |
| `rejectionReason` | `TEXT?` | Required when `REJECTED`/`RESUBMISSION_REQUIRED`. |
| `createdAt`, `updatedAt` | `TIMESTAMP` | Standard timestamps. |

Constraints and indexes:

- unique `(vehicleId, category, version)`
- partial unique `(vehicleId, category)` where `isCurrent = true`
- index `(vehicleId, category, isCurrent)`
- index `(status, expiresAt)`
- `version > 0`
- `expiresAt > issuedAt` when both are provided

### Replacing a document

The old current row becomes `isCurrent = false` and `status = SUPERSEDED`. A new row is created with
the next version. The old file and review fields are never overwritten.

---

## 5. `vehicle_history`

Append-only audit trail. One row is written in the same transaction as every vehicle or document
change.

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `vehicleId` | `TEXT` | FK → `vehicles.id`, `ON DELETE CASCADE`. |
| `documentId` | `TEXT?` | FK → `vehicle_documents.id`, `ON DELETE SET NULL`. |
| `action` | `VehicleHistoryAction` | What happened. |
| `fromStatus` / `toStatus` | enum? | Vehicle status transition. |
| `fromDocumentStatus` / `toDocumentStatus` | enum? | Document status transition. |
| `actorId` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. Null for system actions. |
| `actorRole` | `TEXT?` | Role at the time of the action (`TVDE_OPERATOR`, `FLEET_MANAGER`, `ADMIN`, `SYSTEM`). |
| `reason` | `TEXT?` | Rejection, suspension, deactivation or other reason. |
| `metadata` | `JSONB?` | Structured context. Never secrets. |
| `createdAt` | `TIMESTAMP` | Default now. |

Indexes: `(vehicleId, createdAt)` and `(documentId, createdAt)`.

The API never updates or deletes history rows.

---

## 6. Legacy data and migration

### 6.1 `20261207120000_part7_vehicle_management`

- Expands `VehicleApprovalStatus` with `DRAFT`, `EXPIRED`, `DEACTIVATED`.
- Adds the new vehicle document and inspection enums.
- Adds the `VehicleHistoryAction` enum.
- Adds vehicle permissions to `FleetManagerPermission`.
- Adds the Part 7 columns to `vehicles`.
- Creates `vehicle_documents` and `vehicle_history`.
- Adds indexes, foreign keys, the partial current-document unique index and check constraints.

### 6.2 `20261207121000_part7_vehicle_document_backfill`

1. Creates current `VEHICLE_REGISTRATION_CERTIFICATE` rows from `registrationDocumentUrl`.
2. Creates current `INSURANCE_CERTIFICATE` rows from `insuranceDocumentUrl`.
3. Maps legacy vehicle status to document status:
   - `APPROVED` / `SUSPENDED` → `VERIFIED`
   - `REJECTED` → `REJECTED`
   - other → `SUBMITTED`
4. Fills `submittedAt`, `approvedAt`, `rejectionReason` and `suspensionReason` where unambiguous.
5. Writes one `CREATED` history row per existing vehicle with `actorRole = SYSTEM`.
6. Writes one `DOCUMENT_ADDED` history row per backfilled document.

Legacy vehicles with no registration/insurance URL get no document row. Their old columns remain
readable and eligibility can fall back to them.

No vehicle is deleted, reclassified as suspended/deactivated, or moved to another Operator by the
migration. Legacy vehicles with no Operator remain in the database and remain non-dispatchable in
strict production mode.

### 6.3 `20261207130000_part7_add_vehicle_registration_number`

Adds the nullable `vehicles.registrationNumber` column that was missing from the first schema
migration. Existing rows keep `NULL`; no data is changed.

### 6.4 `20261207140000_part7_vehicle_document_under_review_history`

Adds `DOCUMENT_UNDER_REVIEW` to `VehicleHistoryAction` so starting a document review is auditable.

### 6.5 `20261207141000_part7_vehicle_history_under_review_constraint`

Replaces the document-history check constraint so `DOCUMENT_UNDER_REVIEW` is accepted when a
`documentId` is present.
