# Part 19 — Driver Earnings & Payout System

Calculates what a Driver earns from each completed Ride, keeps the payable balance, and pays it out.
Part 16 owns the fare, Part 17 the Customer payment, Part 18 the ledger, Part 20 the Operator
settlement and Part 21 refund eligibility. Part 19 posts to the Part 18 ledger and keeps no second
balance: every balance is derived from the earning records. `driverId` is `DriverProfile.id` (ADR-002).

**Everything that depends on an open business or legal decision is off by default.** As shipped, the
backend calculates and records earnings; it posts no payable, makes nothing available and pays nobody.

| Document | Contents |
|---|---|
| [01 - Audit & Decisions](../../archive/Part-19/01-AUDIT-AND-DECISIONS.md) | Architecture audit (§29), open decisions (§28), defaults and gaps |
| [02 - Database Schema](./02-DATABASE-SCHEMA.md) | Models, constraints, triggers, migration |
| [03 - Configuration](./03-CONFIGURATION.md) | Flags and settings |
| [04 - API Endpoints](./04-API-ENDPOINTS.md) | Endpoints, validation, events |
| [05 - Workflows](./05-WORKFLOWS.md) | Earning, adjustment, payout, reconciliation, jobs, ledger journals |
| [06 - Roles & Permissions](./06-ROLES-AND-PERMISSIONS.md) | Role matrix, permission codes, maker-checker |
| [07 - Errors](./07-ERRORS.md) | Error codes and statuses |
| [08 - Testing & Postman](./08-TESTING.md) | Suites, Postman folder, safe local setup |
