# What I Did in Part 7

This is the plain-English implementation summary for Part 7 Vehicle Management.

## Why I built it

Before Part 7, vehicles could only be registered by a Driver, had four approval statuses and stored
two document URLs directly on the vehicle. There was no document versioning, no inspection/TVDE
record, no vehicle audit trail and no Operator/Fleet Manager vehicle API.

Part 7 makes vehicle management an Operator/Fleet Manager responsibility, with Administrator
verification, document versions, expiry tracking, Driver eligibility and a complete audit trail.

## What changed

### Database

I extended the existing `Vehicle` rather than creating a second vehicle table. I added:

- `DRAFT`, `EXPIRED` and `DEACTIVATED` statuses;
- registration number/authority/date;
- insurance provider, policy and start date;
- inspection type/date/expiry;
- IMT/TVDE registration details;
- optional unique VIN;
- lifecycle timestamps and reasons;
- creator/reviewer relations.

I added:

- `VehicleDocument` — one row per document version, with its own verification status, issue/expiry
  dates and uploader/reviewer;
- `VehicleHistory` — append-only vehicle and document audit trail.

I also added Part 7 vehicle permissions to Fleet Managers.

### Legacy compatibility

- Existing vehicle rows, statuses and assignments are preserved.
- Legacy registration/insurance URLs were backfilled into `VehicleDocument` rows where possible.
- Existing vehicles with no document rows keep the old eligibility fallback.
- `brand`, `licensePlate`, `capacity` and `vehicleType` remain the stored fields.
- Responses expose `make`, `registrationPlate`, `passengerCapacity`, `vehicleCategory` and
  `status` as aliases.
- `approvalStatus` remains stored and returned for compatibility.

### Access control

- Operator owners implicitly have every vehicle permission.
- Fleet Managers need an ACTIVE membership, an approved Operator and the specific permission.
- Cross-Operator vehicle IDs return `404`.
- Only Admin verifies documents and approves/rejects vehicles.

### API

Added Operator/Fleet Manager routes for:

- create, list, detail and update;
- photos;
- submit/resubmit;
- document upload/replacement and document listing;
- suspension and deactivation.

Added Admin routes for:

- global list/detail;
- document verification;
- vehicle approval/rejection;
- suspension, deactivation, reinstatement and reactivation.

Removed Driver vehicle mutations and kept `GET /vehicles/me` read-only.

### Documents and approval

- Registration, insurance and inspection documents are mandatory at submission.
- TVDE evidence is mandatory when TVDE/IMT data is present.
- Replacing a document marks the old version `SUPERSEDED` and creates the next version.
- Rejection requires a reason.
- Vehicle approval requires every current mandatory document to be `VERIFIED`.
- Approval is separate from Driver–Vehicle assignment.

### Lifecycle

Implemented:

- `DRAFT` → `PENDING_REVIEW`;
- approve/reject;
- rejection reason and resubmission;
- suspension and reinstatement;
- deactivation and reactivation;
- automatic expiry.

No delete endpoint exists. Suspended, deactivated and expired records remain.

### Expiry and eligibility

- A daily BullMQ sweep runs at 02:00 Lisbon time.
- Vehicle list/detail reads also synchronise expiry.
- Lapsed documents become `EXPIRED`.
- An approved vehicle with lapsed compliance becomes `EXPIRED`.
- System history is written.
- Operator owner and assigned Driver are notified.
- Driver eligibility now understands `EXPIRED`, `DEACTIVATED`, document rejection, pending
  documents and document expiry.

### Notifications and history

Vehicle lifecycle and document actions write append-only history and notify the Operator owner
and, where applicable, the assigned Driver. Notification failure never fails the business action.

## How I tested it

1. **Vehicle management integration** — 17 checks across CRUD, permissions, documents, review,
   lifecycle, expiry, notifications and history.
2. **Vehicle eligibility integration** — 9 checks covering dispatch/search/accept for each status
   and document state, plus assignment history.
3. **Driver eligibility regression** — 55 checks.
4. **Part 6 association regression** — 47 checks.
5. **Postman/Newman** — 40 requests, 85 assertions, 0 failures.
6. **Static validation** — Prisma validate/migrate status, type-check, build and lint.

The seeded ready Driver remains eligible throughout.

## Problems and fixes

- The first schema migration omitted `registrationNumber`; I added a forward migration rather than
  rewriting an applied migration.
- `DOCUMENT_UNDER_REVIEW` needed a new history action and check-constraint update.
- Action responses initially returned history before the new row was written. I fixed this by
  re-reading the vehicle after writing history.
- The legacy vehicle eligibility script used removed Driver mutation routes. I rewrote it around
  the new vehicle/document model.
- The expired-document test needed an issue date older than the expiry date to satisfy the database
  check constraint.
- The Postman limited-manager request initially failed validation before authorization because its
  plate was too long; it now sends a valid body and correctly asserts `403`.

## Things deliberately left out

- No vehicle deletion endpoint.
- No Driver–Vehicle assignment API changes.
- Deactivation is terminal for Operators/Fleet Managers; Admin reactivation returns the vehicle to
  `PENDING_REVIEW`.
- No central platform-wide audit table; Part 7 uses the same append-only history pattern as Part 6.
- Legacy operator-less vehicles are preserved and remain non-dispatchable in strict mode.

## Where things are

- Schema: `prisma/schema/tvde.prisma`, `manager.prisma`, `users.prisma`, `drivers.prisma`
- Migrations: `prisma/migrations/2026120712*`, `2026120713*`, `2026120714*`
- API/module: `src/modules/vehicle/`
- Eligibility: `src/modules/driver/eligibility.service.ts`
- Expiry worker: `src/queues/vehicle-expiry.*`
- Tests: `scripts/test-vehicle-management.ts`, `scripts/test-vehicle-eligibility.ts`
- Postman: `Part 7 - ...` folders in `postman/DeliGo Ride-Sharing API.postman_collection.json`
  and `postman/DeliGo-TVDE-Local.postman_environment.json`
- Runner: `scripts/run-part7-postman.ts`
