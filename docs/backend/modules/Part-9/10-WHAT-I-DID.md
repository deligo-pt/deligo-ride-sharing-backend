# Part 9 — What I Did

## Scope

Implemented Driver Eligibility Management end-to-end on branch `Part-8&9-by-Mesbah`, on top of the
Part 8 commit `c1af42e`:

- Phase 0: branch rename and push, read-only schema/docs/Postman mapping.
- Phase 1: schema, migration, management service, overrides, audit, automatic hooks.
- Phase 2: tests, Postman integration, documentation and full verification.

No other branch (`Part-8-by-Mesbah`, `Mesbahul-Alam`, `dev`, `main`) was rewritten. The old Part 8
remote branch still points at `c1af42e`.

## Schema

- Extended `EligibilityTrigger` with management, registration, contract, status and dispatch triggers.
- Added `DriverEligibilityStatus`, `DriverEligibility` (latest calculated status/reasons/time) and
  canonical columns on `DriverEligibilityHistory`.
- Added `DriverEligibilityOverride` and its two enums.
- Added an append-only `DriverEligibilityAudit`, including `STATUS_CHANGED`.
- Added a partial unique index and CHECK constraints for active overrides, windows, kind and
  revocation/expiry.
- Added IMT registration expiry and criminal-record evidence to `DriverProfile`.
- Added `contractRequired` to associations so legacy/seed rows are not retroactively blocked.
- Kept `DriverEligibilityHistory` and the existing `seq` chain intact.

## Backend

- `src/modules/eligibility/`:
  - access (`ADMIN` / Operator `DRIVER_VIEW`, scope `404`);
  - presenter;
  - validation;
  - list/detail/history/audit/recheck;
  - create/revoke override;
  - expiry synchronisation.
- `EligibilityService` now loads active overrides in its snapshot:
  - `BLOCK` adds `DRIVER_MANUALLY_BLOCKED` / `COMPLIANCE_RESTRICTION_ACTIVE`;
  - `EXEMPTION` removes only allow-listed reason codes, including their canonical equivalents;
  - `appliedOverrides` is returned to management and Driver callers.
- Added the central canonical reason registry (`eligibility.reason.ts`) and status mapping.
- Added checks for registration, personal data, identity, licence, Group 2, CMTVDE/IMT,
  criminal-record evidence, Operator, association, contract, Vehicle, documents and assignment.
- Added `validateDriverForDispatch`, which fails closed on unreadable data.
- Added `observeDriverProfiles`, `observeDriverByProfileId`, `observeDriverByUserId`,
  `observeDriversForOperator` and `observeDriversForVehicle` helpers.
- Added non-blocking re-evaluation hooks after KYC, documents, registration, contracts,
  associations, Operator, Vehicle, assignment and account-status changes.

## API

Admin:

`GET /admin/driver-eligibility`, `GET /admin/driver-eligibility/:id`,
`GET /admin/driver-eligibility/:id/history`, `GET /admin/driver-eligibility/:id/audit`,
`POST /admin/driver-eligibility/:id/recheck`,
`POST /admin/driver-eligibility/:id/overrides`,
`PATCH /admin/driver-eligibility/:id/overrides/:overrideId/revoke`.

Operator/Fleet Manager (`DRIVER_VIEW`):

`GET /operator/driver-eligibility`, `GET /operator/driver-eligibility/:id`,
`GET /operator/driver-eligibility/:id/history`, `GET /operator/driver-eligibility/:id/audit`,
`POST /operator/driver-eligibility/:id/recheck`.

Driver:

`GET /drivers/me/eligibility/history`; the existing `GET /drivers/me/eligibility` now returns
`appliedOverrides`.

## Tests

- `npm run test:driver-eligibility-management` → 30/30.
- `npm run test:postman:part9` → 19 requests, 64 assertions, 0 failed.
- `npm run test:driver-assignment` → 11/11.
- `npm run test:driver-eligibility` → 55/55.
- Prisma validate, migrate status, migrate diff, type-check and scripts type-check are clean.

## Postman

- Added three Part 9 folders to the existing panel structure.
- Added a dedicated runner and shared fixture helper.
- Extended the full runner to create/clean Part 9 fixtures.
- Added `postman:verify:part9`: zero duplicate Part 9 folders, request names, method + URL
  endpoints, full request signatures and saved responses.
- No hardcoded email; all ids/tokens use environment placeholders.

## Documentation

Added `docs/backend/modules/Part-9/` with the same numbered structure as Parts 6–8 and updated the docs index.

## Deliberate decisions

- **No new permission.** `DRIVER_VIEW` already expresses “may see Drivers of this Operator”; a
  separate eligibility permission would create a second role-management migration for little gain.
- **Overrides are Admin-only.** The party that benefits from availability should not exempt its own
  compliance gaps.
- **Allow-list, not a bypass.** Exemptions are limited to documentary/date gaps. Identity, KYC,
  association, assignment and vehicle-approval blockers cannot be exempted.
- **Underlying data is never rewritten.** An override changes the verdict, not the documents,
  expiry dates or association.
- **History and audit are separate.** History answers “what changed?”; audit answers “who asked?”.
- **Hooks are best-effort after commit.** They keep history current without making a committed
  business action depend on bookkeeping. Dispatch/acceptance still synchronously runs the engine.
- **Expired overrides remain as history.** They move to `EXPIRED`, are audited, and never block a
  replacement.
