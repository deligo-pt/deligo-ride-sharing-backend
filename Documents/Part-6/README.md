# Part 6 — Driver–Operator Association

Frontend-friendly documentation for the Driver–Operator association module.

| Document | Contents | Status |
|---|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Tables, enums, fields, constraints, statuses, migration and legacy data | ✅ Phase 1 |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Feature flags, defaults, dev accounts, Fleet Manager membership and permissions | ✅ Phase 2 |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | Every endpoint, payload, response shape, status reference and pagination | ✅ Phase 3 |
| [04 — Workflows](./04-WORKFLOWS.md) | Invitation, Driver request, acceptance, contract, suspension, termination, validity | ✅ Phase 3 |
| [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Access matrix, Fleet Manager permissions, owner-only management, consent audit | ✅ Phase 3 |
| [06 — Errors](./06-ERRORS.md) | Domain error codes, causes, fixes and eligibility reasons | ✅ Phase 3 |
| [07 — Testing](./07-TESTING.md) | Automated suite coverage, setup, safety guards and execution | ✅ Phase 6 |
| [08 — Validation Rules](./08-VALIDATION.md) | Field rules, limits, contract/date/URL validation, business invariants | ✅ Phase 7 |
| [09 — Postman Collection](./09-POSTMAN.md) | New folder, requests, variables, run order and verification | ✅ Phase 7 |
| [10 — What I Did](./10-WHAT-I-DID.md) | A plain-English summary of the implementation, tests and trade-offs | ✅ Final |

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
