# Part 10 — Testing

## 1. Dispatch integration service suite

Command:

```powershell
npm run test:dispatch-integration
```

Runs against a throwaway local PostgreSQL database with all migrations applied and local Redis. It
creates its own Operators, Drivers, documents, Vehicle and assignment, and cleans up.

Coverage (10 tests):

- go-online marks the Redis availability record; offline removes it;
- go-online blocked for `NOT_ELIGIBLE` with structured `errorSources` reasons;
- go-online blocked for `TEMPORARILY_BLOCKED` (manual `BLOCK`) and the stale Redis record is removed
  with `DISPATCH_RESTRICTED` + `REDIS_INVALIDATED` audits;
- go-online blocked for `ELIGIBILITY_REVIEW`;
- dispatch search filtering excludes ineligible Drivers;
- the pre-dispatch gate rejects a Driver who became ineligible after discovery, cleans Redis,
  audits `PRE_DISPATCH_REJECTED` and continues;
- an `ELIGIBLE →` ineligible transition cleans Redis and audits `DISPATCH_RESTRICTED`;
- restoration audits `ELIGIBILITY_RESTORED` and does **not** auto-online;
- idempotent cleanup removes only Redis (the Driver account and profile remain);
- an eligibility restriction never cancels an active ride.

Result:

```text
10 dispatch integration tests passed.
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
Part 10 environment keys: 2
Part 10 duplicate endpoints: 0
Part 10 duplicate request signatures: 0
Part 10 Postman verification passed.
```

## 4. Regression suites

Run on the Part 10 throwaway database (`npm run seed:dev` first for the ride-pricing suite):

| Suite | Result |
|---|---|
| `npm run test:dispatch-integration` | 10/10 passed |
| `npm run test:driver-eligibility-management` | 30/30 passed |
| `npm run test:driver-eligibility` | 55/55 passed |
| `npm run test:postman:part10` | 5 requests, 17 assertions, 0 failed |
| `npm run postman:verify:part10` | 0 duplicates |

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
