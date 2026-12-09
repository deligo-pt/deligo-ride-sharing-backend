# Part 9 — Driver Eligibility Management

Backend documentation for Part 9: the management layer over the existing Driver eligibility engine,
manual overrides, audit history and automatic re-evaluation hooks.

| Document | Contents |
|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Tables, enums, constraints and migration |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Permissions, seed changes and local fixtures |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | Admin, Operator, Fleet Manager and Driver routes |
| [04 — Workflows](./04-WORKFLOWS.md) | Evaluation, overrides, expiry, rechecks and hooks |
| [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | RBAC matrix and Operator scoping |
| [06 — Errors](./06-ERRORS.md) | Domain codes, statuses and troubleshooting |
| [07 — Testing](./07-TESTING.md) | Service suite, Postman suite and regression results |
| [08 — Validation](./08-VALIDATION.md) | Query/body rules, allow-list and DB checks |
| [09 — Postman](./09-POSTMAN.md) | Folders, environment, runner and fixtures |
| [10 — What I Did](./10-WHAT-I-DID.md) | Implementation summary and trade-offs |

## Quick summary

Part 9 does **not** create a second eligibility engine. It exposes and manages the existing
`EligibilityService` verdict:

- Admin list/detail/history/audit/recheck;
- Operator and Fleet Manager read access to Drivers in their own fleet (`DRIVER_VIEW`);
- Driver self history;
- audited `BLOCK` and `EXEMPTION` overrides;
- automatic re-evaluation after KYC, Driver document, association, Operator, Vehicle, assignment and
  account-status changes.

The verdict carries a canonical status (`NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`,
`TEMPORARILY_BLOCKED`), canonical reason codes and the calculation time. Registration completion or
account activation alone is never enough.

`BLOCK` adds the stable reason code `DRIVER_MANUALLY_BLOCKED` and canonical
`COMPLIANCE_RESTRICTION_ACTIVE` with `TEMPORARY` severity. `EXEMPTION` suppresses only a narrow
documentary allow-list and can never exempt identity, KYC, association or assignment blockers.

Overrides are never deleted. They move `ACTIVE` → `REVOKED` or `ACTIVE` → `EXPIRED`, and every
management action and status change is recorded in `driver_eligibility_audit`.

`validateDriverForDispatch` is the fail-closed check for booking/dispatch: unreadable data returns
`NOT_ELIGIBLE` + `ELIGIBILITY_DATA_UNAVAILABLE`, never permission to continue.
