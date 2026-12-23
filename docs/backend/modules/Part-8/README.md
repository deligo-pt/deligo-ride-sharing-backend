# Part 8 — Driver–Vehicle Assignment

Backend documentation for the Part 8 assignment module: schema, permissions, validation,
lifecycle, operational validity, audit trail, testing and Postman integration.

| Document | Contents |
|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Tables, enums, relations, conflict indexes, audit model |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Permissions, seed changes and local fixtures |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | Every Operator, Fleet Manager and Admin route with payloads |
| [04 — Workflows](./04-WORKFLOWS.md) | Create, change, suspend, reactivate, terminate and history |
| [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | RBAC matrix and assignment permissions |
| [06 — Errors](./06-ERRORS.md) | Domain codes, statuses and troubleshooting |
| [07 — Testing](./07-TESTING.md) | Service tests, Newman suites and regression results |
| [08 — Validation](./08-VALIDATION.md) | Driver, Operator, Vehicle and conflict rules |
| [09 — Postman](./09-POSTMAN.md) | Unified collection folders, environment and Part 8 runner |
| [10 — What I Did](./10-WHAT-I-DID.md) | Implementation summary and trade-offs |

## Quick summary

A `DriverVehicleAssignment` links one Driver profile to one Vehicle for one TVDE Operator.
Assignments are never deleted. A change creates a **new** row and marks the previous row
`REPLACED`, linked through `previousAssignmentId`. Suspension keeps the pair reserved; termination
frees it.

Statuses:

`ACTIVE` → `SUSPENDED` → `ACTIVE`

From `ACTIVE` / `SUSPENDED` → `TERMINATED`.

From `ACTIVE` → `REPLACED` when a new assignment takes over.

Part 8 is deliberately stricter than a simple status check: assignment creation and reactivation
run the full Driver eligibility, Operator association, Vehicle compliance and conflict engine.
Every read also computes `isOperationallyValid` and `invalidityReasons[]` dynamically.
