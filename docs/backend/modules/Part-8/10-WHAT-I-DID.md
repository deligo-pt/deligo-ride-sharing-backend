# Part 8 — What I Did

## Scope

Implemented Driver–Vehicle Assignment end-to-end on branch `Part-8-by-Mesbah`:

- Phase 1: schema, migrations, conflict indexes, audit model.
- Phase 2: RBAC, validation engine, assignment lifecycle, dynamic operational validity, audit trail
  and tests.
- Phase 3: documentation, unified Postman integration, full Newman verification, cleanup, commit
  and push.

No other branch (`Mesbahul-Alam`, `dev`, `main`) was modified.

## Schema

- Added `DriverVehicleAssignmentStatus` values `SUSPENDED` and `REPLACED`; kept `PENDING` as
  legacy.
- Added the Operator relation, suspension fields, notes and self-referencing change chain.
- Added `DriverVehicleAssignmentHistory` and its action enum.
- Added live-status partial unique indexes for Driver and Vehicle, plus suspension/closure/
  replacement checks.
- Added six Fleet Manager assignment permissions.

The seed was corrected so the ready Driver’s assignment has `tvdeOperatorId`; without this,
Operator-scoped APIs could not see the seeded assignment.

## Backend

- `AssignmentAccess` resolves the Operator from the owner/active membership and enforces the six
  permissions.
- `assignment.eligibility.ts` validates Driver/account/KYC/documents/licence/IMT, Operator
  association/licence, Vehicle approval/documents/dates and the same-Operator rule.
- `assignment.service.ts` implements create, change, suspend, reactivate, terminate, candidate
  lists, list/detail/history and read-only Admin oversight.
- Every lifecycle action uses status-guarded updates and writes an audit row in the same
  transaction.
- Every read computes `isOperationallyValid` and `invalidityReasons[]`.
- Reassignment never overwrites the old row: it becomes `REPLACED` and the new row links through
  `previousAssignmentId`.

## API

Operator/Fleet Manager:

`GET eligible-drivers`, `GET eligible-vehicles`, `GET /`, `GET /history`, `GET /:id`,
`GET /:id/history`, `POST /`, `POST /:id/change`, `PATCH /:id/suspend`, `PATCH /:id/reactivate`,
`PATCH /:id/terminate`.

Admin read-only:

`GET /admin/assignments`, `GET /admin/assignments/history`, `GET /admin/assignments/:id`,
`GET /admin/assignments/:id/history`.

## Tests

- `npm run test:driver-assignment` → 11/11.
- `npm run test:postman:part8` → 42 requests, 114 assertions, 0 failed.
- `npm run test:postman:full` → 178 requests, 484 assertions, 0 failed, exit 0.
- `npm run test:association` → 47/47.
- `npm run test:vehicle-management` → 17/17.
- Prisma validate/status/diff, type-check, scripts type-check and test-safety all clean.

The full collection is panel-oriented; a few stateful Part 6 panel requests are guarded/skipped in
the single full pass because they require interleaved multi-pass execution. Their lifecycle is
covered 47/47 by `test:association`.

## Postman

- Integrated Part 8 into the existing Operator, Fleet Manager and Admin panel folders.
- Removed all hardcoded email addresses from requests/scripts; all use environment placeholders.
- Added a Part 8 runner with isolated fixtures and zero-trace cleanup.
- Added a full-collection runner with a unique forwarded IP per request to avoid rate-limit
  collisions.
- Fixed role-specific refresh-token routing so refreshing one portal cannot corrupt another
  portal’s token.

## Documentation

Added `docs/backend/modules/Part-8/` with the same numbered structure as Part 6 and Part 7. Updated the docs
index and the integration report.

## Deliberate decisions

- `tvdeOperatorId` is nullable only for legacy rows; every Part 8-created assignment sets it.
- `SUSPENDED` is included in the live conflict indexes, so a suspended pair cannot be silently
  taken by another assignment.
- IMT/CMTVDE registration is required by default. The schema has no CMTVDE expiry column, so
  presence is enforced; the flag in `assignment.constant.ts` can relax it for a market that does
  not require the number.
- Group 2 is represented by the verified driving licence and `licenseNumber`; the schema does not
  store licence categories separately.
- Admin oversight is read-only by design. Mutation stays with the owning Operator/Fleet Manager.
