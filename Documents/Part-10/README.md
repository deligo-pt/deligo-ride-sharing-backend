# Part 10 — Driver Eligibility & Dispatch Integration

Backend documentation for Part 10: the direct integration between the centralized Driver
Eligibility service and the Dispatch system, with reliable Redis availability/location cleanup,
pre-dispatch validation and dispatch-specific audit logging.

| Document | Contents |
|---|---|
| [01 — Database Schema](./01-DATABASE-SCHEMA.md) | New audit actions and migration |
| [02 — Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Redis keys, TTLs and status boundaries |
| [03 — API Endpoints](./03-API-ENDPOINTS.md) | No new endpoints; how existing ones surface the behavior |
| [04 — Workflows](./04-WORKFLOWS.md) | The nine requirements mapped to flows |
| [06 — Errors](./06-ERRORS.md) | Structured blocking reasons and domain codes |
| [07 — Testing](./07-TESTING.md) | Service suite and regression results |
| [09 — Postman](./09-POSTMAN.md) | Coverage and the dispatch integration folder |
| [10 — What I Did](./10-WHAT-I-DID.md) | Implementation summary and decisions |

## Quick summary

Part 10 does **not** add a second eligibility engine or a new HTTP endpoint. It makes the existing
centralized `EligibilityService` the single, enforced source of truth for every dispatch path and
closes the two remaining gaps Part 9 left open:

1. **Redis consistency** — an ineligible Driver's Redis availability and location/dispatch records
   are now removed idempotently, so a stale Redis entry can never resurface them.
2. **Pre-dispatch gate** — a final, fail-closed live eligibility validation runs immediately before
   a ride request is sent; a Driver who is no longer `ELIGIBLE` is skipped, cleaned from Redis,
   audited, and dispatch continues to the next candidate.

The canonical statuses `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED` and `ELIGIBILITY_REVIEW` are blocked
from go-online and from dispatch candidates. Eligibility restoration (`→ ELIGIBLE`) never puts a
Driver back online automatically — only the normal go-online flow does. An eligibility restriction
never cancels an active/ongoing ride.

Four dispatch audit actions are added to `driver_eligibility_audit`: `DISPATCH_RESTRICTED`,
`REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED` and `ELIGIBILITY_RESTORED`.
