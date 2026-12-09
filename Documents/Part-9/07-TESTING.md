# Part 9 — Testing

## 1. Service integration suite

Command:

```powershell
npm run test:driver-eligibility-management
```

The suite runs against a throwaway local PostgreSQL database with all migrations applied. It creates
its own Operators, Drivers, documents, Vehicle and assignment and cleans up.

Coverage:

- eligible Driver evaluated with no reasons;
- Admin list filters (`eligible`, `reasonCode`, Operator scope) and detail;
- Operator scope: own Driver visible, foreign Driver `404`;
- `DRIVER_VIEW` required; a Fleet Manager without it gets `403`;
- `BLOCK`: verdict, `DRIVER_MANUALLY_BLOCKED`, history, audit, duplicate conflict;
- revoke restores the previous verdict;
- `EXEMPTION`: only the allow-listed reason is suppressed;
- non-exemptible code rejected by validation;
- expired override marked `EXPIRED` and ignored;
- recheck audit and history refresh;
- assignment suspension triggers automatic re-evaluation with `ASSIGNMENT_CHANGE`;
- Driver self history is scoped to that Driver.

Result:

```text
13 Part 9 eligibility management tests passed.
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
requests   24
assertions 68
failed      0
Part 9 Postman collection passed.
```

## 3. Regression suites

Run on the Part 9 throwaway database:

| Suite | Result |
|---|---|
| `npm run test:driver-assignment` | 11/11 passed |
| `npm run test:driver-eligibility` | 55/55 passed |
| `npm run test:driver-eligibility-management` | 13/13 passed |
| `npm run test:postman:part9` | 24 requests, 68 assertions, 0 failed |

## 4. Static checks

```powershell
npx prisma validate
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema --script
npm run type-check
npm run type-check:scripts
```

Expected: schema valid, migrations current, empty diff, no TypeScript errors.

## 5. Clean database procedure

```powershell
npx prisma migrate deploy
npm run seed:dev
npm run test:driver-eligibility-management
npm run test:postman:part9
```

Use a database whose name starts with `throwaway` for the service suites. The Postman runner only
requires a local database and the seed accounts.
