# Part 9 — Testing

## 1. Service integration suite

Command:

```powershell
npm run test:driver-eligibility-management
```

The suite runs against a throwaway local PostgreSQL database with all migrations applied. It creates
its own Operators, Drivers, documents, Vehicle and assignment and cleans up.

Coverage:

- eligible Driver evaluated with `ELIGIBLE` and no reasons;
- Admin list filters (`status`, `eligible`, `reasonCode`, Operator scope) and detail;
- Operator scope: own Driver visible, foreign Driver `404`;
- `DRIVER_VIEW` required; a Fleet Manager without it gets `403`;
- `BLOCK`: `TEMPORARILY_BLOCKED`, canonical `COMPLIANCE_RESTRICTION_ACTIVE`, history, audit, duplicate conflict;
- revoke restores `ELIGIBLE`;
- `EXEMPTION`: the canonical documentary reason is suppressed;
- non-exemptible code rejected by validation;
- expired override marked `EXPIRED` and ignored;
- recheck audit and history refresh;
- registration completion alone is not enough; a fully compliant registration yields `ELIGIBLE`;
- missing identity documents, expired driving licence, missing Group 2, missing/expired CMTVDE/IMT,
  pending/expired criminal check, suspended/unapproved Operator, expired Operator licence,
  inactive association, missing/expired contract, unapproved Vehicle, expired insurance/inspection,
  expired Vehicle documents, missing/inactive assignment;
- assignment and Vehicle changes trigger automatic recalculation with `ASSIGNMENT_CHANGE` /
  `VEHICLE_CHANGE`;
- history/audit store previous/new status, reasons, calculatedAt and trigger;
- `validateDriverForDispatch` detects a newly expired licence immediately;
- `validateDriverForDispatch` fails closed with `ELIGIBILITY_DATA_UNAVAILABLE` when data is unavailable;
- Driver self history is scoped to that Driver.

Result:

```text
30 Part 9 eligibility management tests passed.
```

## 2. Part 9 Postman suite

Command:

```powershell
npm run test:postman:part9
```

The runner:

- verifies the seeded Operator owner, Fleet Manager, Admin and Driver;
- creates dedicated Part 9 fixtures;
- starts the API in-process with the test-only Redis stand-in;
- runs the three `Part 9 - ...` folders;
- removes fixtures and temporary reports.

Result:

```text
requests   19
assertions 64
failed      0
Part 9 Postman collection passed.
```

## 3. Regression suites

Run on the Part 9 throwaway database:

| Suite | Result |
|---|---|
| `npm run test:driver-assignment` | 11/11 passed |
| `npm run test:driver-eligibility` | 55/55 passed |
| `npm run test:driver-eligibility-management` | 30/30 passed |
| `npm run test:postman:part9` | 19 requests, 64 assertions, 0 failed |

## 4. Static checks

```powershell
npx prisma validate
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
npm run type-check
npm run type-check:scripts
npm run postman:verify:part9
npm run build
```

Expected: schema valid, migrations current, empty diff, no TypeScript errors, zero Part 9 duplicate
folders/requests/endpoints/saved responses, and a clean build.

## 5. Clean database procedure

```powershell
npx prisma migrate deploy
npm run seed:dev
npm run test:driver-eligibility-management
npm run test:postman:part9
```

Use a database whose name starts with `throwaway` for the service suites. The Postman runner only
requires a local database and the seed accounts.
