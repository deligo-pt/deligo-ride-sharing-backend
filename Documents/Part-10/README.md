# Part 10 — Driver Eligibility & Dispatch Integration

Backend documentation for Part 10: the direct integration between the centralized Driver
Eligibility service and the Dispatch system, with reliable Redis availability/location cleanup,
a final pre-dispatch validation, reactive eligibility-change handling and dispatch-specific audit
logging.

| Document | Contents |
|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | Audit actions, Redis key space and state tables |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Redis keys/TTLs, status boundary and seed |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | Where the behaviour is observable (no new routes) |
| [04 — Workflows](./04-WORKFLOWS.md) | Every requirement as a flow, with edge cases and acceptance criteria |
| [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Who is blocked and who can see the restriction |
| [06 — Errors](./06-ERRORS.md) | Structured blocking reasons, domain codes and new audit actions |
| [07 — Testing](./07-TESTING.md) | Service suite, Postman suite and regression results |
| [08 — Validation](./08-VALIDATION.md) | Availability, dispatch and Redis-cleanup validation rules |
| [09 — Postman](./09-POSTMAN.md) | Folders, environment, fixtures and runner |
| [10 — What I Did](./10-WHAT-I-DID.md) | Implementation summary and trade-offs |

## Quick summary

Part 10 does **not** add a second eligibility engine or a new HTTP endpoint. It makes the existing
centralized `EligibilityService` the single, enforced source of truth for every dispatch path and
closes the two gaps Part 9 left open:

1. **Redis consistency** — an ineligible Driver's Redis availability and location/dispatch records
   are removed idempotently, so a stale Redis entry can never resurface them.
2. **Pre-dispatch gate** — a final, fail-closed live eligibility validation runs immediately before
   a ride request is sent; a Driver who is no longer `ELIGIBLE` is skipped, cleaned from Redis,
   audited, and dispatch continues to the next candidate.

```text
Go-online ──▶ EligibilityService.setAvailability ──▶ evaluateOne + observe
Search    ──▶ EligibilityService.filterEligible   ──▶ batch evaluate + observe
Request   ──▶ DispatchEligibilityService.gateCandidates ──▶ validateDriverForDispatch (fail-closed)
Accept    ──▶ EligibilityService.assertEligible   ──▶ evaluateOne (unchanged, Part 2)
```

### The dispatchable boundary

| Canonical status | Dispatchable? | Go-online? |
|---|---|---|
| `ELIGIBLE` | ✅ | ✅ |
| `ELIGIBILITY_REVIEW` | ❌ | ❌ |
| `NOT_ELIGIBLE` | ❌ | ❌ |
| `TEMPORARILY_BLOCKED` | ❌ | ❌ |

### Four new audit actions

`DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`, `ELIGIBILITY_RESTORED`, all
written with `actorRole = SYSTEM`.

## Acceptance criteria

| # | Criterion | Where verified |
|---|---|---|
| 1 | Backend enforces eligibility on every dispatch path; Redis is never the authority. | 04 §1 |
| 2 | Go-online blocked for `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED`, `ELIGIBILITY_REVIEW` with structured reasons. | 04 §2, 08 §1 |
| 3 | Dispatch search excludes ineligible Drivers even with a stale Redis entry. | 04 §3 |
| 4 | Final live validation before send; rejected candidate is skipped, cleaned and audited. | 04 §4 |
| 5 | Redis cleanup is idempotent and never deletes the account or DB history. | 04 §5, 08 §4 |
| 6 | Every relevant status change triggers recalculation + Redis sync. | 04 §6 |
| 7 | Restoration to `ELIGIBLE` never auto-onlines the Driver. | 04 §7 |
| 8 | An active/ongoing ride is never cancelled by a restriction. | 04 §8 |
| 9 | Blocking reasons are preserved and exposed; all dispatch actions are audited. | 04 §9, 03 §4 |
