# Test Execution Summary

Date: 2026-12-07 / 2026-12-08
Branch: `Mesbah-part-6-and-7` (with `origin/dev` merged at `4b0e090`)
Local infrastructure: PostgreSQL `127.0.0.1:5433`, Redis `127.0.0.1:6379`, RustFS `9000/9001`.

## 1. Static checks

| Check | Command | Result |
|---|---|---|
| Prisma schema | `npx prisma validate` | ✅ valid |
| Prisma formatting | `npx prisma format` | ✅ formatted |
| Migration drift (DB vs schema) | `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema` | ✅ empty (no drift) |
| Migrations applied | `npx prisma migrate deploy` | ✅ 35 migrations, all applied |
| Prisma client | `npx prisma generate` | ✅ generated |
| Dev seed | `npm run seed:dev` | ✅ all accounts, including `admin@deligo.test`, `fleet.limited@deligo.test`, `driver.free@deligo.test` |
| TypeScript (app) | `npm run type-check` | ✅ no errors |
| TypeScript (scripts) | `npm run type-check:scripts` | ✅ no errors |
| Build | `npm run build` | ✅ success |
| Lint | `npx eslint . --quiet` | ✅ 0 errors (warnings remain, existing style) |
| Safety classification | `npm run test:safety` | ✅ all 20 checks |

## 2. Integration suites on the seeded local database

| Suite | Command | Result |
|---|---|---|
| Part 6 association lifecycle | `npm run test:association` | ✅ 47 / 47 |
| Part 7 vehicle management | `npm run test:vehicle-management` | ✅ 17 / 17 |

## 3. Dev Driver Registration / KYC / document suites (throwaway database)

The throwaway database was created fresh, migrated, and seeded before these runs:
`postgresql://postgres:postgrespassword@127.0.0.1:5433/throwaway_deligo_integration`.

| Suite | Command | Result |
|---|---|---|
| Driver registration | `npm run test:driver-registration` | ✅ 26 / 26 |
| Driver registration end-to-end | `npm run test:driver-registration-e2e` | ✅ 11 / 11 |
| KYC transitions | `npm run test:kyc-transitions` | ✅ 24 / 24 |
| KYC suspension | `npm run test:kyc-suspension` | ✅ 26 / 26 |
| KYC policy | `npm run test:kyc-policy` | ✅ 39 / 39 |
| Driver document policy | `npm run test:driver-document-policy` | ✅ 48 / 48 |
| Driver document versioning | `npm run test:driver-document-versioning` | ✅ 30 / 30 |
| Driver document API | `npm run test:driver-document-api` | ✅ 24 / 24 |
| Driver document activation | `npm run test:driver-document-activation` | ✅ 14 / 14 (after fixture fix) |
| Driver document schema | `npm run test:driver-document-schema` | ✅ 18 / 18 |
| Driver document upload | `npm run test:driver-document-upload` | ✅ 14 / 14 (fake-storage warnings are expected) |
| Driver document download | `npm run test:driver-document-download` | ✅ 14 / 14 (fake signing warning is expected) |
| Driver document cleanup | `npm run test:driver-document-cleanup` | ✅ 6 / 6 |
| Driver document backfill | `npm run test:driver-document-backfill` | ✅ 17 / 17 |
| Operator licence expiry | `npm run test:operator-licence-expiry` | ✅ 18 / 18 (after onboarding fix) |
| Operator document expiry | `npm run test:operator-document-expiry` | ✅ 21 / 21 |
| KYC expiry | `npm run test:kyc-expiry` | ✅ 15 / 15 |
| KYC expiry responses | `npm run test:kyc-expiry-responses` | ✅ 11 / 11 |
| Association policy (dev) | `npm run test:association-policy` | ✅ 33 / 33 |
| Eligibility config | `npm run test:eligibility-config` | ✅ 10 / 10 |
| Vehicle eligibility | `npm run test:vehicle-eligibility` | ✅ exit 0 |
| Driver eligibility | `npm run test:driver-eligibility` | ✅ 55 / 55 (after seeding pricing rules) |

## 4. Authentication suites (throwaway database)

| Suite | Command | Result |
|---|---|---|
| Driver auth | `npm run test:driver` | ✅ all driver auth tests passed |
| Admin auth and invitation | `npm run test:admin` | ✅ all admin auth tests passed (after updating the obsolete customer password login to the code-based flow) |
| End-to-end auth | `npm run test:e2e` | ✅ all 10 E2E tests passed |

## 5. Newman runs

All reports are in this folder.

| Run | Collection | Requests | Assertions | Failed |
|---|---|---|---|---|
| Part 6 (standalone, seeded temp data) | `Documents/Part-6/Part-6-Driver-Operator-Association.postman_collection.json` | 71 | 236 | 0 |
| Part 7 (standalone, seeded temp data) | `Documents/Part-7/Part-7-Vehicle-Management.postman_collection.json` | 40 | 85 | 0 |
| Integrated root collection — role logins + Part 7 | `DeliGo Ride-Sharing API.postman_collection.json` | 42 | 96 | 0 |
| Driver registration subset — pending Driver login + GET/PUT registration | root collection subset | 3 | 11 | 0 |
| Full backend smoke — public, all role logins, customer/driver/operator/Fleet Manager/Admin/Super Admin read-only, permission boundaries | generated from existing root collection requests | 59 | 241 | 0 |
| **Total** | | **215** | **669** | **0** |

### 5.1 Full backend smoke composition

The smoke run is assembled from the **existing root collection requests**, with each request using
its role token:

- `00 - Getting Started` (health, API root)
- `01a - Role Logins` (7 roles)
- Customer code sign-in (request code + verify), find nearby drivers, estimate fare, validate promo,
  list recurring profiles
- Driver: dashboard, eligibility, history, KYC requirements/status/documents, registration status,
  private documents, own vehicle, profile, rides, notifications, reviews, emergency contacts,
  support tickets
- Operator: onboarding status, operator vehicles, driver list, association list, Fleet Manager
  members
- Fleet Manager: the same operator-scoped lists with `fmToken`
- Expected-403 boundaries: read-only Fleet Manager, limited Fleet Manager vehicle create, ADMIN
  cannot invite SUPER_ADMIN
- Admin: users, all KYC/document/registration review queues, vehicles, promos, SOS, analytics,
  finance, pricing, global associations
- Super Admin: user list

It is read-only by design. The state-changing Part 6 and Part 7 workflows are covered by their
standalone suites (71 and 40 requests). Report: `full-backend-smoke-newman.html` / `.json`.

Files:

- `part6-newman.html`, `part6-newman.json`
- `part7-newman.html`, `part7-newman.json`
- `integrated-root-newman.html`, `integrated-root-newman.json`
- `driver-registration-newman.html`, `driver-registration-newman.json`
- `full-backend-smoke-newman.html`, `full-backend-smoke-newman.json`

Newman runners now write the HTML and JSON reports automatically:

```powershell
npm run test:postman:association
npm run test:postman:vehicle
```

## 6. Notes

- The dev suites require `NODE_ENV=development`, a database whose name starts with `throwaway`,
  and Redis DB 14; the guard enforces this. They were run with those values.
- The local dev database remains usable after the runs; temporary Newman data was removed.
- `test:driver-document-upload` and `test:driver-document-download` log expected fake-storage
  messages because they use an in-memory S3 substitute; both suites pass.
- `test:driver-eligibility` logs `Unique constraint failed` lines on purpose — they are the test
  cases that prove the database refuses a second active ride.
- The root collection was rebuilt from the raw Git blobs on 2026-12-08 after a non-ASCII
  encoding issue (the Part 6 folder en dash and accented request bodies). The checked-in file now
  contains no replacement/garble characters.
