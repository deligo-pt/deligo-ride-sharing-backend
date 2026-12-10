# Part 10 — Testing

## 1. Dispatch integration service suite

Command:

```powershell
npm run test:dispatch-integration
```

Runs against a throwaway local PostgreSQL database with all migrations applied and local Redis. It
creates its own Operators, Drivers, documents, Vehicle and assignment, and cleans up.

Coverage (22 tests: 2 unit + 20 integration/E2E):

- unit: the dispatchable boundary and the restriction/restoration transition matrix;
- eligible Driver goes online → is in the dispatch search set → receives a `RIDE_REQUEST`
  (end-to-end through `RideService.requestRide`);
- go-online blocked for `NOT_ELIGIBLE` with structured `errorSources` reasons;
- go-online blocked for `TEMPORARILY_BLOCKED` (manual `BLOCK`) and the stale Redis record is removed
  with `DISPATCH_RESTRICTED` + `REDIS_INVALIDATED` audits;
- go-online blocked for `ELIGIBILITY_REVIEW`;
- search excludes every ineligible status even with stale Redis keys, and `reconcileRedis` cleans them;
- `requestRide` never delivers to an ineligible Driver with stale Redis;
- the pre-dispatch gate rejects a Driver who became ineligible after discovery, cleans Redis,
  audits `PRE_DISPATCH_REJECTED` and dispatches to the next eligible Driver;
- an `ELIGIBLE →` ineligible transition cleans Redis and audits `DISPATCH_RESTRICTED`;
- restoration audits `ELIGIBILITY_RESTORED`, does **not** auto-online, and manual go-online then works;
- idempotent cleanup removes only Redis (the Driver account and profile remain);
- an eligibility restriction never cancels an active ride, and new requests are blocked;
- cross-module triggers each recalculate + clean Redis + audit `DISPATCH_RESTRICTED`: Driver account
  suspension, expired mandatory document, rejected mandatory document, Operator suspension, Operator
  licence expiry, inactive association, terminated assignment, `VehicleService.suspendVehicle`,
  `AssignmentService.suspendAssignment`.

Result:

```text
22 Part 10 dispatch integration tests passed.
```

## 2. Part 10 Postman suite

Command:

```powershell
npm run test:postman:part10
```

The runner:

- verifies the seeded Operator owner and Admin exist;
- creates a dedicated Part 10 fixture: an otherwise-eligible Driver with a manual `BLOCK` override;
- starts the API in-process with the test-only Redis stand-in;
- runs the three `Part 10 - ...` folders (Driver, Operator, Admin);
- removes fixtures and temporary reports.

Coverage:

- Driver go-online is refused `403 DRIVER_NOT_ELIGIBLE` with structured `errorSources`;
- Operator reads the blocked Driver verdict (`TEMPORARILY_BLOCKED`, `COMPLIANCE_RESTRICTION_ACTIVE`);
- Operator reads the `DISPATCH_RESTRICTED` audit row;
- Admin reads the Driver detail with the restricted status;
- Admin reads the `DISPATCH_RESTRICTED` audit row.

Result:

```text
requests   5
assertions 17
failed     0
Part 10 Postman collection passed.
```

## 3. Postman hygiene audit

```powershell
npm run postman:verify:part10
```

Fails on any duplicate Part 10 folder, request name, method + URL endpoint, full request signature,
saved response, or duplicate `part10*` environment key. It also checks that no `part10*` key collides
with an existing environment key, and reports pre-existing cross-part endpoint reuse separately as
intentional variants (a different role/body/query hitting an existing route).

Result:

```text
Part 10 folders: 3
Part 10 requests: 5
Part 10 environment keys: 3
Part 10 duplicate endpoints: 0
Part 10 duplicate request signatures: 0
Part 10 Postman verification passed.
```

## 4. Regression suites

Run on the Part 10 throwaway database (`npm run seed:dev` first for the ride-pricing suite):

| Suite | Result |
|---|---|
| `npm run test:safe` | 0 failures |
| `npm run test:driver-eligibility` | 55/55 passed |
| `npm run test:driver-eligibility-management` | 30/30 passed |
| `npm run test:dispatch-integration` | 22/22 passed |
| `npm run test:driver-assignment` | 11/11 passed |
| `npm run test:association` | 47 checks passed |
| `npm run test:vehicle-management` | passed |
| `npm run test:postman:part10` | 5 requests, 17 assertions, 0 failed |
| `npm run postman:verify:part10` | 0 duplicates |
| `npm run test:postman:full` | 225 requests, 620 assertions, 0 failed |

The full `test:integration` matrix (auth, eligibility, association, vehicle, assignment, ride, KYC,
driver documents, registration, operator expiry, referral/wallet, admin, social) passes on the
throwaway database. Two pre-existing test-fixture gaps were fixed during verification so that
"eligible" fixtures include the `imtDriverRegistrationNumber` the Part 9 canonical engine requires
(association and vehicle-management suites).

## 5. Static checks

```powershell
npx prisma validate
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
npm run type-check
npm run type-check:scripts
npm run build
```

Expected: schema valid, migrations current, empty diff, no TypeScript errors, and a clean build.

## 6. Clean database procedure

```powershell
# create the throwaway database, then:
npx prisma migrate deploy
npm run seed:dev
npm run test:dispatch-integration
npm run test:postman:part10
```
