# Part 8 — Testing

## 1. Service integration suite

Command:

```powershell
npm run test:driver-assignment
```

The suite runs directly against a throwaway local database with all migrations applied. It creates
its own Operators, Drivers, Vehicles, documents, associations and assignments and cleans up.

Coverage:

- request-schema validation;
- RBAC: Operator owner, full Fleet Manager, view-only Fleet Manager, no membership, Admin write
  rejection, suspended Operator;
- pre-assignment validation: missing association, suspended association, KYC not approved, missing
  documents, expired licence, missing IMT registration, unapproved Vehicle, missing Vehicle
  documents, expired insurance;
- conflict prevention for Driver and Vehicle;
- create with actor/timestamp/history;
- candidate lists include eligible pairs and exclude assigned pairs;
- change/reassignment preserves the old row, links `previousAssignmentId`, keeps history and puts
  the old Driver offline;
- suspend, duplicate-while-suspended, reactivate with revalidation, terminate and re-create;
- dynamic operational validity after association/Vehicle changes;
- Admin read-only oversight;
- audit trail actor/metadata for every transition.

Result:

```text
11 Part 8 assignment tests passed.
```

## 2. Part 8 Postman suite

Command:

```powershell
npm run test:postman:part8
```

The runner:

- verifies the seeded Operator, full/limited Fleet Managers and Admin;
- creates dedicated positive and negative Driver/Vehicle fixtures;
- starts the API in-process;
- runs the three `Part 8 - ...` folders;
- removes all fixtures and temporary reports.

Result:

```text
requests   42
assertions 114
failed     0
Part 8 Postman collection passed.
```

## 3. Full unified Newman run

Command:

```powershell
npm run test:postman:full
```

The runner starts the API in-process against the local development database, creates a unique
environment (run id, contact phone and forwarded IP), and runs the entire collection.

Result on a freshly migrated and seeded throwaway database:

```text
requests          178
assertions        484
failed assertions   0
failed scripts      0
exit code           0
```

Some stateful Part 6 panel requests are intentionally skipped by the `fullE2E` guard because the
panel-oriented collection interleaves Operator and Driver actions that require multiple passes.
Those flows are covered by the dedicated Part 6 suite:

```text
npm run test:association → 47 checks passed, 0 failed
```

Part 7 lifecycle is covered by:

```text
npm run test:vehicle-management → 17 checks passed, 0 failed
```

## 4. Static checks

```powershell
npx prisma validate
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
npm run type-check
npm run type-check:scripts
npm run test:safety
```

Expected: schema valid, migrations up to date, empty diff, no TypeScript errors and all safety
checks green.

## 5. Database setup for a clean run

```powershell
npx prisma migrate deploy
npm run seed:dev
```

For the throwaway database, set `DATABASE_URL` and `DIRECT_URL` to a database whose name starts
with `throwaway`, then migrate, seed and run the suites. Drop the database afterwards.

## 6. What was not run here

The full collection’s stateful Part 6 panel requests are guarded/skipped in the single full run and
exercised by `test:association`. The Part 8 service and Postman suites are fully executed.
