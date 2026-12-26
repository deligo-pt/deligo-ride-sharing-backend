# Dev Integration Report

**Branch:** `Mesbah-part-6-and-7`
**Compared with:** `origin/dev` (`4b0e090`)
**Merge base:** `741b34a`
**Date:** 2026-12-08
**Status:** Completed — merged, migrated, seeded, built, tested and documented. Nothing was pushed to `dev` or `main`.

---

## 1. Executive summary

| Item | My branch | `origin/dev` |
| --- | --- | --- |
| Commits after the merge base | **22** | **3** |
| Files changed vs merge base | 99 | 163 |
| Main feature | Part 6 Driver–Operator Association + Part 7 Vehicle Management | Driver Registration, Driver KYC transitions, Driver documents / private storage, Operator licence expiry reminders |
| Shared Postman requests | Identical to dev request-by-request | Base collection |
| Hard conflict | `operator_members.permissions` added by both sides with **different enum types** | Same |

The branches mostly added **different** features. The real overlap was one column
(`operator_members.permissions`) and two parallel designs for the same association concepts.
All work from both sides is preserved; one duplicate column is suppressed, and one duplicate
dev permission enum remains defined but unused for compatibility.

Decisions approved by the branch owner:

1. Keep both association designs (my Part 6 API + dev's versioned-contract/event tables and policy).
2. Make `FleetManagerPermission` the single stored permission type, extended with dev's three
   extra values (`ASSOCIATION_MANAGE`, `CONTRACT_UPLOAD`, `CONTRACT_ACCEPT`); keep dev's
   `OperatorMemberPermission` enum defined but unused.
3. Keep my modified documentation alongside dev's new guides.
4. Add a local `ADMIN` seed account.

Additional safe additions made during testing: an unassociated eligible Driver
(`driver.free@deligo.test`) and a read-only Fleet Manager (`fleet.limited@deligo.test`) so manual
Part 6/Part 7 workflows need no hand-made accounts.

---

## 2. Commits on each side

### 2.1 My branch — 22 commits

Part 6 (Driver–Operator Association):

- `e1035c0` schema, history and fleet permissions (phase 1)
- `467d091` feature flags and fleet manager seed (phase 2)
- `76503db` association lifecycle, fleet permissions, driver/operator APIs
- `58aeae4` eligibility integration and operator licence validity
- `a58ddae` IMT licence dates for association activation
- `069caea` operators can cancel invitations before driver response
- `078abee` non-null fleet manager permissions
- 8 documentation commits and 1 Part 6 Newman commit (`b40fdf0`)

Part 7 (Vehicle Management):

- `64d8878` vehicle lifecycle schema
- `fb47d9b` vehicle CRUD and access control
- `f016cd1` document review and lifecycle actions
- `f761802` expiry sweep and eligibility integration
- `35b00f6` integration suites and Postman package

### 2.2 `origin/dev` — 3 commits (author `umayermdemon`)

| Commit | Date | What it does |
| --- | --- | --- |
| `38fd109` | 2026-12-06 | Operator licence expiry management, expiry reminders, KYC expiry validation, notification FCM cleanup |
| `13fc80b` | 2026-12-07 | Driver KYC transition logic, driver document module, private storage, upload hardening |
| `4b0e090` | 2026-12-07 | Driver Registration module (controller, service, policy, validation, route), Postman rewrite, docs restructure |

`4b0e090` is the Driver Registration commit requested in the task; it is reviewed in section 5.

---

## 3. What was changed by each side

### 3.1 Dev — Team Leader changes

- **Driver Registration**: `GET/PUT /driver-registrations/me`, submit/cancel, admin list/get/complete;
  DRAFT → SUBMITTED → COMPLETED/CANCELLED; personal details + address; identity locked after KYC.
- **Driver KYC transitions**: approval/rejection/suspension/unblocking in `kyc.transition.ts`,
  shared review schemas, user standing restoration.
- **Driver documents**: versioned records/files, policy, projection, query service, audit,
  backfill, cleanup, private bucket with signed downloads, upload signature checks.
- **Operator licence expiry**: KYC endpoint to set expiry, expiry reminders (email/push/ledger/
  reconciler/candidate/source), validation, notification changes.
- **Schema**: `driver_registration`, `driver_documents`, `association-contracts`,
  `expiry-reminders`, additive columns on `driver_profiles`, `operator_members` and
  `driver_operator_associations`.
- **Postman**: complete official collection rewrite + environment additions.
- **Docs**: new registration guides and docs index; old frontend docs removed.

### 3.2 My branch — Part 6 and Part 7

Part 6:

- Full association lifecycle (invitation/request → consent → confirmation → ACTIVE →
  suspension/reinstatement → termination request/confirmation → terminated), rejection, expiry.
- Contract fields on the association, append-only `DriverOperatorAssociationHistory`.
- `FleetManagerPermission` model enforced by `association.access.ts`.
- Operator licence capture/renewal, eligibility integration and reason codes.
- Feature flags for driver-initiated requests, termination confirmation and contract requirement.
- 28 Postman requests, 47-check integration suite.

Part 7:

- Vehicle CRUD scoped to an approved Operator, Fleet Manager permissions.
- Document versioning, review (verify/reject/replace), approval lifecycle
  (DRAFT → PENDING_REVIEW → APPROVED/REJECTED → SUSPENDED → DEACTIVATED → EXPIRED → REACTIVATED).
- Append-only `VehicleHistory`, expiry sweep queue/worker, eligibility integration.
- `Part 7 - ...` folders in the unified Postman collection, 17-check integration suite, eligibility tests.

---

## 4. Conflict inventory and resolution

### 4.1 `operator_members.permissions` — hard conflict (resolved)

Both sides added the same column:

- mine: `FleetManagerPermission[]` (13 values, including all vehicle permissions)
- dev: `OperatorMemberPermission[]` (4 values)

**Resolution:** one column, type `FleetManagerPermission`, extended with dev's
`ASSOCIATION_MANAGE`, `CONTRACT_UPLOAD`, `CONTRACT_ACCEPT`. New migration
`20261207160000_integrate_dev_permissions`. Dev's enum stays in the Prisma schema and is created
by dev's migration, but no code writes it (dev's code did not reference it either).

Dev's contract migration was edited in exactly one place: the duplicate
`ALTER TABLE "operator_members" ADD COLUMN "permissions"` line was removed (the column already
exists from my migration). Its enum, CHECK constraint, tables, foreign keys and triggers are
unchanged. This is documented inline in that migration.

### 4.2 Two association designs — coexist (approved)

| Concept | My Part 6 (live API) | Dev (tables + unused policy) |
| --- | --- | --- |
| Contract | flat fields on `driver_operator_associations` | `DriverOperatorContract` + `DriverOperatorContractAcceptance` + `contractId` |
| Invitation | association status `INVITED` / `PENDING_ACCEPTANCE` | `DriverInvitation` + `invitationId` |
| Audit | `DriverOperatorAssociationHistory` | `DriverOperatorAssociationEvent` |

Both are in the schema and both migrations are applied. My Part 6 API continues to use the flat
fields/history. Dev's `association.policy.ts`, contract tables and events remain available for the
future versioned-contract flow and are currently not imported by any route. Nothing was deleted.

### 4.3 Documentation deletion — keep both (approved)

Dev deleted most `docs/Frontend/*` files (and a few old docs) and added 7 new registration guides.
My branch had modified 13 of the deleted files for Part 6/7.

**Resolution:** the 13 files I modified were kept (their deletions were not accepted); dev's
new `docs/README.md` and guides were added. Old docs my branch did not modify were deleted as dev
intended. `docs/backend/modules/Part-6` and `docs/backend/modules/Part-7` were untouched.

### 4.4 Semantic conflicts found during testing (resolved)

| Conflict | Resolution |
| --- | --- |
| My onboarding business details accepted IMT licence dates; dev requires Admin/KYC to own the dates | Removed the dates from `businessDetailsSchema` and `updateBusinessDetails`; kept `PATCH /operator/licence`. Docs updated. Dev's `test:operator-licence-expiry` now passes. |
| Dev's document-activation fixture created an Operator with no IMT licence/expiry, which Part 6 eligibility correctly refuses | Fixture updated with a licence number and future expiry. Suite passes 14/14. |
| Dev's static safety classifier did not know my Part 6/7 suites or Postman runners | Added a documented `LOCAL_DB_SUITES` category; verifiers classified as tooling. `test:safety` passes. |
| Dev's admin auth test signed a customer in with a password | Updated to the current OTP flow. `test:admin` passes. |
| Root Postman collection sent both collection-level `accessToken` and Part 7 role tokens | Part 7 Authorization headers converted to request-level bearer auth. Root Newman passes 42/42. |

### 4.5 Migration collisions

Two timestamps are shared but the folder names differ, so Prisma orders them
lexicographically:

- `20261206150000_add_driver_registration_schema` before
  `20261206150000_association_permissions_not_null`
- `20261207120000_add_association_history_truncate_guards` before
  `20261207120000_part7_vehicle_management`

All 35 migrations applied successfully on top of the existing 29. `prisma migrate diff` reports
**no drift** between the database and the merged schema.

---

## 5. Driver Registration review (`4b0e090`)

| Concern | Implementation | Compatibility |
| --- | --- | --- |
| Routes | `/driver-registrations/me` (GET/PUT/submit/cancel), admin list/get/complete | Additive; existing `/drivers`, `/kyc`, `/vehicles`, `/associations` unchanged |
| Controller / service / policy / validation | `driver-registration.*` module, Zod, pure policy | Compiles and passes 26 + 11 integration checks |
| KYC integration | Enhances `kyc.policy.ts` / `kyc.service.ts`; no bypass | Part 6 eligibility reads the same KYC statuses |
| Documents | Versioned `DriverDocumentRecord` / `DriverDocumentFile`, private bucket, signed downloads | Coexists with legacy KYC URLs and Part 7 vehicle documents |
| Authentication / authorisation | `authenticate` + `authorize('DRIVER'/'ADMIN')` | Same middleware as Parts 6/7 |
| Storage | `RUSTFS_PRIVATE_BUCKET`, signing endpoint, TTL, orphan cleanup | Config additions only |
| Registration requirements | No change forced on existing registration; identity locked after approved KYC | `driver.pending` is the safe manual registration account |
| Tests | 26 registration, 11 e2e, 24 document API, 14 activation, 18 schema, etc. | All pass |

No dev registration behaviour was removed. The only integration edit to dev code was the
operator onboarding licence rule described above.

---

## 6. What was integrated

- Merge commit with all 3 dev commits, preserving all 22 Part 6/7 commits.
- Union schema for assignments, drivers, manager, tvde and users; all four new dev schema files.
- All 6 pending dev migrations applied, with one duplicate permission column suppressed.
- New reconciliation migration for the extended permission enum.
- Dev routes (`/driver-documents`, `/driver-registrations`), server private-bucket bootstrap,
  expiry-reminder code and KYC transitions are active.
- Dev Postman collection used as the base; shared requests are byte-identical, my Part 6 folder,
  licence-renewal request and Part 7 folder added.
- Dev docs guides added; my modified docs kept.
- Local seed extended with `admin@deligo.test`, `fleet.limited@deligo.test`,
  `driver.free@deligo.test`; existing seed accounts and data preserved.
- Dev test scripts fixed where they no longer matched the merged rules:
  `test-driver-document-activation.ts`, `test-operator-licence-expiry.ts` (no change needed after
  code fix), `test-safety.ts`, `test-admin-auth.ts`.
- Newman reports are generated automatically by the Part 6/7 runners.

**Not integrated / intentionally kept apart**

- Dev's `OperatorMemberPermission` is not used as the column type (one column is required); the
  enum remains defined.
- Dev's versioned-contract association flow is not wired into requests because dev itself does not
  wire it; its tables/policy are preserved.
- `docs/Frontend` files that dev deleted and my branch did not modify remain deleted, matching dev.
- `test:vehicle-eligibility` guards against non-throwaway databases; it was run against a throwaway
  database.

---

## 7. Bugs found and fixed

| # | Bug | Fix |
| --- | --- | --- |
| 1 | Onboarding business details wrote IMT licence dates, contradicting dev's KYC ownership rule | Removed dates from onboarding validation/service; dedicated endpoint retained |
| 2 | Dev document-activation fixture lacked operator licence → false eligibility | Fixture given a licence number and future expiry |
| 3 | Safety classifier rejected new Part 6/7 scripts | Added `LOCAL_DB_SUITES`, classified verifiers |
| 4 | Admin auth test used removed customer password login | Switched to OTP flow |
| 5 | Root Postman Part 7 requests got 403 from the wrong collection token | Request-level bearer auth per role token |
| 6 | Driver-registration Newman Save failed on empty `profilePicture` / locked `driver.ready` | Temp env avatar URL; pending Driver for registration |
| 7 | Driver-eligibility test had no pricing rules in the throwaway DB | Seeded the throwaway database |

Full details: `docs/backend/archive/Postman-Testing/FAILED-TESTS-AND-RESOLUTIONS.md`.

---

## 8. Testing results

| Area | Result |
| --- | --- |
| `prisma validate` / `prisma format` | ✅ valid / formatted |
| `prisma migrate deploy` | ✅ 35 migrations applied |
| Drift check | ✅ empty |
| `npm run seed:dev` | ✅ all accounts (including new admin/limited/free-driver) |
| `npm run type-check` | ✅ |
| `npm run type-check:scripts` | ✅ |
| `npm run build` | ✅ |
| `npx eslint . --quiet` | ✅ 0 errors |
| `npm run test:safety` | ✅ all 20 checks |
| Part 6 `test:association` | ✅ 47 / 47 |
| Part 7 `test:vehicle-management` | ✅ 17 / 17 |
| Part 7 `test:vehicle-eligibility` | ✅ exit 0 |
| Dev registration/KYC/document suites | ✅ 26 + 11 + 24 + 26 + 39 + 48 + 30 + 24 + 14 + 18 + 14 + 14 + 6 + 17 + 18 + 21 + 15 + 11 + 33 + 10 + 55 |
| Auth `test:driver`, `test:admin`, `test:e2e` | ✅ all passed |
| Newman Part 6 | ✅ 71 requests / 236 assertions / 0 failed |
| Newman Part 7 | ✅ 40 requests / 85 assertions / 0 failed |
| Newman integrated root (logins + Part 7) | ✅ 42 requests / 96 assertions / 0 failed |
| Newman driver registration subset | ✅ 3 requests / 11 assertions / 0 failed |
| Newman full backend smoke (public + all roles + read-only panels + boundaries) | ✅ 59 requests / 241 assertions / 0 failed |

Detailed counts and commands: `docs/backend/archive/Postman-Testing/TEST-EXECUTION-SUMMARY.md`.
Reports: `docs/backend/postman/*.html` and `*.json`.

### 8.1 Full end-to-end regression (2026-12-09)

All Postman assets were merged into one collection and executed again:

- Part 6 folders in the unified collection: 71 requests / 236 assertions / 0 failed.
- Part 7 folders in the unified collection: 40 requests / 85 assertions / 0 failed.
- Unified top-to-bottom run across all 21 folders: 198 requests / 607 assertions / 0 failed.
- Driver registration subset: 3 / 11 / 0.
- Full backend smoke built from the existing root requests (public, customer OTP, Driver,
  Operator, Fleet Manager, expected-403 boundaries, Admin and Super Admin read-only):
  59 / 241 / 0.

The unified run used `postman/DeliGo Ride-Sharing API.postman_collection.json` and
`postman/DeliGo-TVDE-Local.postman_environment.json`; the Admin folder was prepared by running
Customer → Driver → Operator once and exporting the environment.

---

## 9. Postman deliverables

- `postman/DeliGo Ride-Sharing API.postman_collection.json` — collection name **DeliGo
  Ride-Sharing API**
  - first five folders: Registration & Approval (Admin review, Customer authentication/profile,
    Driver registration, TVDE Operator onboarding, shared reference)
  - `Part 6 - 00` … `Part 6 - 10`: 71-request Driver–Operator association workflow
  - `Part 7 - 00` … `Part 7 - 04`: 40-request vehicle management workflow
  - every login, sign-up verification, OTP verification and refresh stores its tokens and ids in the
    environment; a collection-level test script chains anything returned
- `postman/DeliGo-TVDE-Local.postman_environment.json` — environment name **DeliGo-TVDE-Local**
  - clean local credentials, `baseUrl`, fixed development OTP, all role tokens, Part 6 ids and Part 7
    vehicle defaults
  - seeded accounts only (no real secrets)
- Manual guide: `docs/backend/postman/README.md`
- Full regression evidence: `docs/backend/postman/full-backend-smoke-newman.html` / `.json` and
  `TEST-EXECUTION-SUMMARY.md` section 5.3

---

## 10. Git

- Merge performed on `Mesbah-part-6-and-7` only.
- No push to `dev`, `main` or any other branch.
- Local merge commit contains the dev integration; follow-up commits contain the report, Postman
  reports, seed additions and documentation corrections.
- Existing Part 6 and Part 7 commits are preserved; the merge is a union, not a rebase.

---

## 11. Part 8 addendum — Driver–Vehicle Assignment

**Branch:** `Part-8-by-Mesbah`  
**Status:** Phase 1 + Phase 2 + Phase 3 complete, committed and pushed to the Part 8 branch only.

### Added

- `DriverVehicleAssignment` lifecycle expansion: `ACTIVE`, `SUSPENDED`, `TERMINATED`, `REPLACED`
  (legacy `PENDING` preserved), Operator relation, suspension/termination metadata, notes and
  `previousAssignmentId` change chains.
- Live-status partial unique indexes: one ACTIVE/SUSPENDED assignment per Driver and per Vehicle.
- `DriverVehicleAssignmentHistory` append-only audit model.
- Six Fleet Manager permissions: `ASSIGNMENT_VIEW`, `ASSIGNMENT_CREATE`, `ASSIGNMENT_UPDATE`,
  `ASSIGNMENT_SUSPEND`, `ASSIGNMENT_REACTIVATE`, `ASSIGNMENT_TERMINATE`.
- Operator/Fleet Manager assignment routes, candidate selection, dynamic operational validity and
  Admin read-only oversight.
- Part 8 documentation: `docs/backend/modules/Part-8/`.
- Part 8 Postman folders inside the Operator, Fleet Manager and Admin panels, plus
  `test:postman:part8` and `test:postman:full` runners.

### Results

| Check | Result |
|---|---|
| `npm run test:driver-assignment` | 11 / 11 |
| `npm run test:postman:part8` | 42 requests / 114 assertions / 0 failed |
| `npm run test:postman:full` | 178 requests / 484 assertions / 0 failed / exit 0 |
| `npm run test:association` | 47 / 47 |
| `npm run test:vehicle-management` | 17 / 17 |
| Prisma validate/status/diff | valid / up to date / empty |
| Type-check, scripts type-check, test-safety | clean |

The panel-oriented collection interleaves some stateful Part 6 Operator/Driver actions that require
multiple passes. The single full run guards those specific requests; the complete Part 6 lifecycle
is covered 47/47 by `test:association`.
