# Part 6 — Driver–Operator Association

Frontend-friendly documentation for the Driver–Operator association module.

| Document | Contents | Status |
|---|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Tables, enums, fields, constraints, statuses, migration and legacy data | ✅ Phase 1 |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Feature flags, defaults, dev accounts, Fleet Manager membership and permissions | ✅ Phase 2 |
| 03 — API Endpoints | Every endpoint, role and permission, request/response, error codes | ⏳ Phase 3 |
| 03 — Workflows | Operator/Fleet Manager invitation, Driver request, acceptance, suspension, termination | ⏳ Phase 3 |
| 04 — Roles & Permissions | Operator owner, Fleet Manager permissions, Driver, Admin | ⏳ Phase 3 |
| 05 — Errors | Error codes and troubleshooting | ⏳ Phase 3 |
| 06 — Postman Collection | Updated collection and environment | ⏳ Phase 7 |

## Quick summary

An association connects one Driver to one TVDE Operator. It is separate from the Driver's vehicle
assignment.

Statuses:

`INVITED` → `PENDING_ACCEPTANCE` → `PENDING_REVIEW` → `ACTIVE`

From `ACTIVE`: `SUSPENDED` (can be reinstated), `TERMINATION_REQUESTED` → `TERMINATED`.
`REJECTED` closes an invitation/request.

Only an `ACTIVE` association with an `APPROVED` Operator that has a valid IMT licence can make a
Driver eligible for rides, and the Driver still needs KYC approval, valid documents and a valid
vehicle assignment.
