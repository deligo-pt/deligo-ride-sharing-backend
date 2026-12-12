# Part 7 — Vehicle Management Workflow

> Derived from `src/modules/vehicle/*`, `src/modules/upload/*`, `src/utils/rustfs.util.ts`, and
> `prisma/schema/tvde.prisma`.

## Purpose & Scope

Vehicle registration and management, independent of Driver registration and of Driver-Vehicle
assignment. Each Vehicle belongs to an Operator and carries insurance, inspection and TVDE/IMT
registration information plus versioned, independently-verified documents. Vehicle approval is a
precondition for assignment (Part 8) and dispatch eligibility (Part 9).

## Actors & Roles

| Actor | Role |
|---|---|
| `TVDE_OPERATOR` (owner) | Registers/updates/submits vehicles and documents, suspends/deactivates. |
| `FLEET_MANAGER` | Same, within Operator scope + granted permissions. |
| `ADMIN` / `SUPER_ADMIN` | Reviews vehicles and documents, approves/rejects, suspends/reinstates/deactivates/reactivates. |
| `DRIVER` | Read-only: `GET /vehicles/me`. |

## Preconditions

- The Operator is `APPROVED` (enforced on creation).
- Vehicle photos/documents are uploaded to RustFS via `POST /upload`.

## Step-by-Step Flow

### Registration & submission (`/operator/vehicles`)

```
POST /operator/vehicles                 → create (DRAFT/PENDING_REVIEW)
PATCH /operator/vehicles/:id            → update details
POST /operator/vehicles/:id/photos      → add photos
POST /operator/vehicles/:id/documents   → add a document (category, number, issue/expiry, fileUrl)
GET  /operator/vehicles/:id/documents   → list documents
POST /operator/vehicles/:id/submit      → PENDING_REVIEW
PATCH /operator/vehicles/:id/suspend    → SUSPENDED
PATCH /operator/vehicles/:id/deactivate → DEACTIVATED
```

### Admin review (`/vehicles`)

```
GET  /vehicles/                         → list (filter by status)
GET  /vehicles/:id                      → detail + history
PATCH /vehicles/:id/documents/:documentId/review → verify/reject a document (reason required)
PATCH /vehicles/:id/review              → approve/reject the vehicle (reject reason required)
PATCH /vehicles/:id/suspend | /reinstate | /deactivate | /reactivate
```

## State Transitions

`DRAFT/PENDING_REVIEW → APPROVED` · `REJECTED` (correctable/resubmittable), `EXPIRED`,
`SUSPENDED` (restorable), `DEACTIVATED`.

Vehicle documents use `DocumentVerificationStatus` (`SUBMITTED → UNDER_REVIEW → VERIFIED` ·
`REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`) with versioning: replacing a document
supersedes the previous version (`isCurrent=false`), preserving every file and its review history.

## Side Effects / Hooks / Redis & Audit

- **History:** `VehicleHistory` append-only rows for CREATED/UPDATED/SUBMITTED/DOCUMENT_*/APPROVED/
  REJECTED/SUSPENDED/REINSTATED/DEACTIVATED/REACTIVATED/EXPIRED, with actor + actorRole + reason.
- **Eligibility recalc:** every vehicle status/document change calls
  `observeDriversForVehicle(vehicleId, 'VEHICLE_CHANGE')`; the expiry sync fires the same trigger.
- **Expiry:** `VehicleExpiryService.syncVehicle`/`syncMatching`/`sweep` mark vehicles `EXPIRED` when
  mandatory evidence lapses (on read and via the daily `vehicle-expiry` BullMQ sweep).

## Failure & Edge-Case Handling

- A Vehicle must belong to an Operator; foreign-Operator access returns 404 (no ID probing).
- Rejected documents and rejected vehicles require a mandatory reason.
- Submission requires documents + valid expiry dates; a vehicle without mandatory documents is refused.
- A suspended/deactivated Operator cannot operate its vehicles (eligibility engine blocks dispatch).
- Approval never creates an assignment; an approved vehicle is only *available* for assignment.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET/POST | `/api/v1/operator/vehicles/`, `/operator/vehicles/:id`, `/:id/*` | TVDE_OPERATOR, FLEET_MANAGER |
| GET | `/api/v1/vehicles/me` | DRIVER |
| GET | `/api/v1/vehicles/`, `/:id` | ADMIN |
| PATCH | `/api/v1/vehicles/:id/review`, `/:id/documents/:documentId/review` | ADMIN |
| PATCH | `/api/v1/vehicles/:id/{suspend,reinstate,deactivate,reactivate}` | ADMIN |
