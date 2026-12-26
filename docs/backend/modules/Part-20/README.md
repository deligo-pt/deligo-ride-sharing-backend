# Part 20 — Operator Revenue & Settlement

Calculates what a TVDE Operator earns from each completed Ride under its commercial agreement, keeps
what the platform owes it, and settles that amount. Part 16 owns the fare, Part 17 the Customer
payment, Part 18 the ledger, Part 19 the Driver earning and Part 21 refund policy. Part 20 posts to
the Part 18 ledger and stores no balance: every balance is derived from records and postings.

**Everything that depends on an open business, legal or accounting decision is off by default.** As
shipped, the backend calculates no Operator revenue, owes nothing and settles nothing.

| Document | Contents |
|---|---|
| [01 - Audit & Decisions](../../archive/Part-20/01-AUDIT-AND-DECISIONS.md) | Audit (§29), open decisions (§30), defaults, added routes, gaps |
| [02 - Database Schema](./02-DATABASE-SCHEMA.md) | Models, constraints, triggers, migration |
| [03 - Configuration](./03-CONFIGURATION.md) | Flags and settings, going live |
| [04 - API Endpoints](./04-API-ENDPOINTS.md) | Endpoints, validation, events |
| [05 - Workflows](./05-WORKFLOWS.md) | Agreement, revenue, holds, adjustments, settlement, jobs, ledger journals |
| [06 - Roles & Permissions](./06-ROLES-AND-PERMISSIONS.md) | Role matrix, permission codes, two administrators |
| [07 - Errors](./07-ERRORS.md) | Error codes and statuses |
| [08 - Testing & Postman](./08-TESTING.md) | Suites, Postman folder, safe local setup |
