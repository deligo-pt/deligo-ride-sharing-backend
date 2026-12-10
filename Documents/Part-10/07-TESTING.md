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

## 2. Regression suites

Run on the Part 10 throwaway database (`npm run seed:dev` first for the ride-pricing suite):

| Suite | Result |
|---|---|
| `npm run test:dispatch-integration` | 10/10 passed |
| `npm run test:driver-eligibility-management` | 30/30 passed |
| `npm run test:driver-eligibility` | 55/55 passed |

## 3. Static checks

```powershell
npx prisma validate
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
npm run type-check
npm run type-check:scripts
npm run build
```

Expected: schema valid, migrations current, empty diff, no TypeScript errors, and a clean build.

## 4. Clean database procedure

```powershell
# create the throwaway database, then:
npx prisma migrate deploy
npm run seed:dev
npm run test:dispatch-integration
```
