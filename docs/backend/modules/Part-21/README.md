# Part 21 — Cancellation & Refund Management

Records why a Ride was cancelled, applies the cancellation policy and its fee, handles no-shows, and
decides and follows every refund of a Ride. Part 13 still changes the Ride, Part 14 the dispatch, Part 15
proves the arrival, Part 17 moves card money, Part 18 wallet money, and Parts 19 and 20 own earnings and
revenue. Part 21 tells them what was decided and stores no balance.

**Fees, compensation, no-shows, refund requests after a completed Ride and refunds to the wallet are off
by default.** As shipped, cancelling is free and a paid Ride that never ran is refunded in full,
automatically, the way it was paid.

| Document | Contents |
|---|---|
| [01 - Audit & Decisions](../../archive/Part-21/01-AUDIT-AND-DECISIONS.md) | Audit (§29), open decisions (§30), defaults, added routes, gaps |
| [02 - Database Schema](./02-DATABASE-SCHEMA.md) | Models, constraints, triggers, migration |
| [03 - Configuration](./03-CONFIGURATION.md) | Flags and settings, going live |
| [04 - API Endpoints](./04-API-ENDPOINTS.md) | Endpoints, validation, events |
| [05 - Workflows](./05-WORKFLOWS.md) | Cancellation, fee, refund, no-show, dispute, job |
| [06 - Roles & Permissions](./06-ROLES-AND-PERMISSIONS.md) | Role matrix, permission codes, two administrators |
| [07 - Errors](./07-ERRORS.md) | Error codes and statuses |
| [08 - Testing & Postman](./08-TESTING.md) | Suites, Postman folder, safe local setup |
