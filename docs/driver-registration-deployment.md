# Handover: Driver Registration and Private Document Versioning

For whoever deploys this and whoever builds the Driver–Operator Association next. API behaviour: the [Driver registration guide](../Implementation%20guide%20for%20frontend/02-registration-and-approval/driver-app-registration-from-signup-to-approval.md) and the [Admin review guide](../Implementation%20guide%20for%20frontend/02-registration-and-approval/admin-and-super-admin-reviewing-registrations.md).

## Rollout checklist

Do these in order.

- [ ] **1. Merge** the reviewed `feat-driver-registration` branch.
- [ ] **2. Back up the database.** Prisma has no down migrations.
- [ ] **3. Set the environment variables** below, but leave `RUSTFS_PRIVATE_BUCKET` **blank** for now. While it is blank, private uploads and submissions answer `503`, so nobody can create private documents before the backfill.
- [ ] **4. Apply migrations:** `prisma migrate deploy` (the `migration` service in Docker Compose).
- [ ] **5. Deploy** the API and the worker.
- [ ] **6. Backfill** the existing documents (below).
- [ ] **7. Turn on private storage:** set `RUSTFS_PRIVATE_BUCKET` and `RUSTFS_SIGNING_ENDPOINT`, restart the API, and look for `RustFS private bucket is ready` (or `created`) in the log. Confirm the bucket refuses anonymous reads.
- [ ] **8. Smoke-test against real storage:** one upload, submit, download link, review. The automated tests use an in-memory storage mock.
- [ ] **9. Ship the frontend** in this order: screens that handle `private-document:<fileId>` markers (Admin and Driver), then the private upload screens.

If you roll the code back after drivers have submitted private documents, the old code will show `private-document:` values as broken links.

## Migrations

`prisma migrate deploy` applies everything in `prisma/migrations/` in folder-name order.

The separate migrations this feature was written with no longer exist: commit `b85e420` squashed the
history into `20261215135915_init`, and `20261216090000_restore_db_invariants` re-creates the
hand-written constraints and triggers that the squash dropped. `prisma migrate` does not detect if
someone later drops those.

> **Stop before step 4 if the database was migrated before the squash.** Its migration history does
> not match this folder, and `init` cannot create tables that already exist. Run
> `prisma migrate status`, then compare the real schema with the repository and agree a baselining
> plan. Do not mark `init` as applied unless every table and column in it is already there.

## Document backfill (mandatory, before private uploads)

Records each existing document as version 1. It never changes the older document row, the account or KYC. Without it, Drivers with pending older documents show them as `MISSING` and cannot submit a registration. A type that already has a version is skipped, which is why it runs first.

**Run it from a repository checkout, not inside the application container.** The images contain no `scripts/` folder, and the production image has no `ts-node`.

```bash
pnpm install --frozen-lockfile && pnpm exec prisma generate
export DOTENV_CONFIG_PATH=/secure/path/production.env   # check which database it names
npm run backfill:driver-documents                       # dry run, writes nothing
```

The env file must satisfy the application's start-up checks, and the database and Redis must be reachable.

Check the dry-run output before applying:

| Field | Expect |
|---|---|
| `dryRun` | `true` |
| `rowsScanned` | Equals `SELECT count(*) FROM driver_documents;` |
| `failed` | `[]`. If not, stop and investigate |
| `recordsToCreate`, `recordsByStatus` | Plausible for your data. Note the numbers |
| `recordsFlagged`, `flaggedByReason` | Many `UNIDENTIFIED_SIDES` is normal: every older licence and identity file is flagged |
| `notRecorded` | Review each entry |

```bash
npm run backfill:driver-documents -- --apply
npm run backfill:driver-documents            # recordsToCreate should now be 0
```

After `--apply`, `recordsCreated` should match the dry run (more if Drivers submitted in between) and `failed` should be `[]`. A repeated run is safe.

## Orphaned upload cleanup

Deletes private uploads that were never submitted and are older than the retention.

```bash
npm run cleanup:driver-document-uploads              # dry run
npm run cleanup:driver-document-uploads -- --apply   # delete
```

**The database and the private bucket must belong to the same environment.** Against another environment's database, every upload looks unreferenced and is deleted. Check `orphaned` and `referenced` in the dry run first. Run it the same way as the backfill. Nothing schedules it.

## Environment variables

New or relevant for this feature. All others are in `.env.example`.

| Variable | Value |
|---|---|
| `RUSTFS_ENDPOINT`, `RUSTFS_REGION`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | Storage, as the server reaches it |
| `RUSTFS_BUCKET` | The existing public bucket (profile photos) |
| `RUSTFS_PRIVATE_BUCKET` | Private documents. Must differ from `RUSTFS_BUCKET` and refuse anonymous access. Blank disables uploads |
| `RUSTFS_SIGNING_ENDPOINT` | Storage as clients reach it. `https` in production. Blank disables downloads |
| `RUSTFS_SIGNED_URL_TTL_SECONDS` | Download link lifetime, 1 to 300. Default 120 |
| `DRIVER_DOCUMENT_ORPHAN_RETENTION_HOURS` | 2 to 8760. Default 24. Uploads must be submitted within this minus one hour |

Never set `LOCAL_TEST_BYPASS_OPERATOR_RULES` outside local testing.

## For the Driver–Operator Association developer

Not built here: invitation endpoints, the `OPERATOR_INVITED` flow and any association logic. `src/modules/association/` holds only a policy file.

**What exists**

- `DriverInvitation`: stores a token **hash** only. `ACCEPTED` requires both `acceptedUserId` and `acceptedAt` (database check).
- `DriverRegistration.invitationId`: unique, and allowed only with `method: OPERATOR_INVITED` (database check).
- **One registration per Driver** (`driverProfileId` is unique). Decide what an invitation does for a Driver who already has a `SELF` registration.
- Registration endpoints list and read `OPERATOR_INVITED` rows, but `PUT`, submit, cancel and complete answer `409`. The guard is `assertSelf` in `src/modules/driver-registration/driver-registration.service.ts`.

**Integration points**

- Completeness rules and the identity lock are pure functions in `driver-registration.policy.ts`. Reuse them.
- Every registration, document and KYC write takes `AuthService.lockUserSessions(tx, userId)` first. Keep that.
- Do not write the older `DriverDocument` row directly; go through the document services, which keep it in step with the versions.
- `EligibilityService` reads the association status, the Operator's status and licence expiry, and the vehicle assignment. It does **not** read `DriverRegistration`. An approved Driver with no association is refused with `OPERATOR_ASSOCIATION_MISSING`.
- The contract, acceptance and event tables are protected by triggers against change or truncation. Test only on a throwaway database that you drop whole; never disable or drop those triggers.

## Known limitations

**Decide on these**

- Locked identity values cannot be corrected through any API, and an approved Driver cannot be rejected. The older `POST /kyc/documents` route that used to reopen them is retired (`410 ENDPOINT_RETIRED`).
- An approved Driver can change address without a new proof of address, and nobody is notified.
- KYC approval and dispatch do not require a completed registration.

**Future enhancements**

- A database audit table. Registration completion and reconciliation are only logged, and reopening a registration clears its dates.
- A queue of flagged records across all Drivers. Today it is one Driver at a time.
- A scheduled job for the upload cleanup.
- An Admin "return to Driver" action for registrations.
- Keeping `DriverProfile.licenseNumber` and `licenseExpiresAt` in step with the document records.
- A rate limit on `PUT /driver-registrations/me`; its `NIF_ALREADY_IN_USE` answer reveals that a NIF is registered.

## Verifying a change

```bash
npm test && npm run type-check && npm run type-check:scripts && npm run build
npm run test:driver-registration        # needs a throwaway local database (name starts with "throwaway") and a local Redis
npm run test:driver-registration-e2e    # sign-up to approved KYC
```

State at handover: `test:admin` and `test:social` fail in the integration tier and were not investigated; `test:social` reports that a pending-verification user was not blocked from social sign-in, so look at it before release. ESLint reports errors in three older test scripts (`test-expiry-reminder-recipients`, `test-kyc-expiry`, `test-operator-licence-expiry`); `src/` has none.
