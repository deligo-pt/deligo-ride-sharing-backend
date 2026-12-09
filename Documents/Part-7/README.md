# Part 7 — Vehicle Management

Frontend and backend documentation for the Part 7 vehicle lifecycle.

| Document | Contents | Status |
|---|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Tables, enums, fields, constraints, legacy backfill | ✅ Phase 1 |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Permissions, dev accounts, seed and expiry worker | ✅ Phase 4 |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | Operator, Admin and Driver endpoints, payloads and responses | ✅ Phase 3 |
| [04 — Workflows & Lifecycle](./04-WORKFLOWS.md) | Registration, review, resubmission, suspension, expiry | ✅ Phase 4 |
| [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Access matrix and Fleet Manager permissions | ✅ Phase 3 |
| [06 — Errors](./06-ERRORS.md) | Domain errors and eligibility reasons | ✅ Phase 4 |
| [07 — Testing](./07-TESTING.md) | Automated suites, coverage and safety guards | ✅ Phase 5 |
| [08 — Validation Rules](./08-VALIDATION.md) | Field, date, URL and business validation | ✅ Phase 3 |
| [09 — Postman Collection](./09-POSTMAN.md) | Collection, environment, runner and run order | ✅ Phase 5 |
| [10 — What I Did](./10-WHAT-I-DID.md) | Implementation summary and trade-offs | ✅ Phase 5 |

## Quick summary

A Vehicle belongs to exactly one TVDE Operator. The Operator owner, or an authorised Fleet Manager,
registers and maintains the vehicle. Only an Administrator verifies documents and approves the
vehicle. Vehicle approval is separate from Driver–Vehicle assignment.

Vehicle statuses:

`DRAFT` → `PENDING_REVIEW` → `APPROVED` / `REJECTED`

From `APPROVED`: `SUSPENDED`, `DEACTIVATED`, `EXPIRED`.
A `REJECTED` or `EXPIRED` vehicle can be corrected and resubmitted.

## Verification snapshot

| Suite | Result |
|---|---|
| Vehicle management integration | 17 checks passed |
| Vehicle eligibility integration | 9 checks passed |
| Driver eligibility regression | 55 checks passed |
| Part 6 association regression | 47 checks passed, 0 failed |
| Part 7 Postman | 40 requests / 85 assertions, 0 failed |
| Prisma / TypeScript / build / lint | All passed |
