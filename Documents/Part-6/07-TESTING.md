# Part 6 — Automated Test Suite

The Driver–Operator association suite is `scripts/test-driver-association.ts`. It exercises the real
Express app, the real Prisma schema and the real database, and creates only prefixed test records
that it removes on completion.

---

## 1. What it covers

| Area | Scenarios |
|---|---|
| Fleet Manager permissions | `DRIVER_VIEW`, `DRIVER_INVITE`, `ASSOCIATION_REVIEW`; denied actions before grant; owner-only member management |
| Invitation lifecycle | `INVITED` → `PENDING_ACCEPTANCE`, notification stored, history rows, duplicate refusal |
| Driver consent | accept/reject, explicit `consent: true`, `driverConsentAt`, consent reset after a contract change |
| Operator review | confirm, reject, activation timestamps, history actor roles |
| Contract rules | signed contract requires a reference, missing contract blocks acceptance/activation, date ordering, version increments |
| Driver-initiated request | disabled by flag, enabled request, operator approval → `PENDING_ACCEPTANCE`, driver acceptance → `ACTIVE` |
| Suspension / reinstatement | offline switch, eligibility reason `OPERATOR_ASSOCIATION_SUSPENDED`, restore |
| Termination | driver request → operator confirm, operator request → driver decline/confirm, direct termination when confirmation is disabled |
| Operator licence / approval | activation refused for missing expiry, expired licence, missing IMT number; renewal unblocks it |
| Onboarding licence dates | submit refused without a future expiry or with an expired one, accepted with a valid date |
| Eligibility | missing, pending, rejected, terminated, active, legacy active without contract, suspended, termination-requested warning, operator suspended/not approved/expired/missing licence |
| Admin oversight | can view and force-suspend/force-terminate, cannot confirm |
| Isolation and regression | another Operator gets `404`; seeded ready Driver remains eligible |

---

## 2. Requirements

- Node.js and the project dependencies installed (`npm install` / `pnpm install`).
- `NODE_ENV` must **not** be `production`.
- `DATABASE_URL` must point to a development database.
- No Redis server is required: the suite installs a test-only in-memory Redis stand-in
  (`scripts/helpers/fake-redis.ts`) for authentication and the rate limiter. This suite does not
  test Redis itself; the other integration scripts remain the place for that.
- The database must have the Part 6 migrations applied (`prisma migrate deploy`).
- The seed is optional, but the "seeded ready Driver remains eligible" check is skipped when
  `driver.ready@deligo.test` is absent.

### Safety guards

- The suite refuses to run when `NODE_ENV=production`.
- If `DATABASE_URL` points to a non-local host, it refuses unless `ALLOW_HOSTED_DB_TEST=true` is
  set, because it writes and deletes test data.
- Test records use `assoc-it.<run>.<tag>.<n>@deligo.test` emails, `AI-<run>-*` licence/plates and
  `Association IT …` trading names. Cleanup removes them in a `finally` block even when a check
  fails.

---

## 3. Running

```powershell
# Local development database
npm run test:association

# Hosted development database (explicit opt-in)
$env:ALLOW_HOSTED_DB_TEST='true'; npm run test:association
```

The suite exits non-zero on the first failed assertion. A successful run ends with:

```text
47 checks passed, 0 failed
```

It can also be run directly:

```powershell
npx ts-node scripts/test-driver-association.ts
```

---

## 4. What to do if it fails

| Symptom | Cause / fix |
|---|---|
| `Refusing to run … DATABASE_URL points to a non-local host` | Set `ALLOW_HOSTED_DB_TEST=true` if this is a development database. |
| `Refusing to run … NODE_ENV must not be "production"` | Use a development environment. |
| `P2002` unique constraint | A previous interrupted run left test data. Remove records with `assoc-it.` emails / `Association IT` trading names, then re-run. Normal runs clean up after themselves. |
| Login `401` | The test users were created correctly? Check `DATABASE_URL` and that the server can write. |
| Seeded-driver check is skipped | `npm run seed:dev` has not been run; this check is optional. |

---

## 5. Current automated coverage

The suite contains 47 checks, covering every association status, both initiation directions, all
Fleet Manager permission gates, contract and consent rules, termination variants, operator licence
activation checks, and eligibility. It is intentionally self-contained and can run in CI against a
disposable development database.

---

## 6. Postman end-to-end (Newman)

The Part 6 folders of the unified collection are executed with Newman:

```powershell
$env:ALLOW_HOSTED_DB_TEST='true'; npm run test:postman:association
```

The runner creates four temporary Drivers and a limited Fleet Manager, starts the API with the
test-only Redis stand-in, runs the `Part 6 - ...` folders of
`postman/DeliGo Ride-Sharing API.postman_collection.json`, then removes the test data and restores
the Operator licence dates.

Latest result:

```text
requests    71   failed 0
assertions 236   failed 0
Part 6 Postman collection passed.
```

The Part 6 folders are also checked structurally by `npm run postman:verify`.
Details: [09 — Postman Collection](./09-POSTMAN.md).
