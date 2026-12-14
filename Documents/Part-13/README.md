# Part 13 - Ride Management

Backend documentation for Part 13: the customer booking flow, the canonical ride lifecycle, driver
assignment and reassignment, driver arrival/start, idempotent completion, multi-actor cancellation
and the role-scoped read APIs.

| Document | Contents |
|---|---|
| [01 - Database Schema](./01-DATABASE-SCHEMA.md) | `Ride`, `RideStatusHistory`, `RideAssignment`, idempotency and outbox models |
| [02 - Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Environment flags, capacity map, retention and seed data |
| [03 - API Endpoints](./03-API-ENDPOINTS.md) | Customer, Driver, Operator, Fleet Manager and Admin routes |
| [04 - Workflows](./04-WORKFLOWS.md) | Creation, assignment, arrival, start, completion, cancellation and concurrency |
| [05 - Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Resource-level access, IDOR protection and PII masking |
| [06 - Errors](./06-ERRORS.md) | The standardized Part 13 error codes and when they are returned |
| [07 - Testing](./07-TESTING.md) | Unit/service, integration, Postman and regression results |
| [08 - Validation](./08-VALIDATION.md) | Every request, transition and state validation rule |
| [09 - Postman](./09-POSTMAN.md) | Folder, environment keys and runner |
| [10 - What I Did](./10-WHAT-I-DID.md) | Implementation summary, boundaries and trade-offs |

## Quick summary

Part 13 owns the ride lifecycle. It does not duplicate dispatch matching, GPS tracking, pricing,
payments, refunds, earnings or notification delivery; it orchestrates them through documented
contracts.

```text
REQUESTED -> SEARCHING -> DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED
     |           |              |                  |                  |
     +-----------+--------------+------------------+------------------+--> CANCELLED
                 +--> NO_DRIVER_FOUND
                 +--> EXPIRED
```

`SCHEDULED`, `ACCEPTED` and `EMERGENCY` are retained from earlier parts: `SCHEDULED` is a
pre-dispatch state for recurring rides, `ACCEPTED` is the legacy name for `DRIVER_ASSIGNED`, and
`EMERGENCY` is the safety overlay. New Part 13 code writes the canonical states.

## Service map

| Concern | File |
|---|---|
| Creation, validation, idempotency | `src/modules/ride/ride.creation.service.ts` |
| Centralized transitions | `src/modules/ride/ride.lifecycle.service.ts` |
| Assignment / reassignment | `src/modules/ride/ride.assignment.service.ts` |
| Arrive / start / complete | `src/modules/ride/ride.operation.service.ts` |
| Cancellation | `src/modules/ride/ride.cancellation.service.ts` |
| Role scopes and room access | `src/modules/ride/ride.access.ts` |
| Transactional outbox | `src/modules/ride/ride.events.ts` |
| Errors, config, logs | `ride.errors.ts`, `ride.config.ts`, `ride.observability.ts` |

## Acceptance criteria

| # | Criterion | Where verified |
|---|---|---|
| 1 | Valid requests create exactly one ride; invalid requests are rejected. | 04 section 1, 08 sections 1-3 |
| 2 | Duplicate requests with the same key replay; key reuse with another payload conflicts. | 04 section 2 |
| 3 | Every transition passes the centralized matrix and writes immutable history. | 04 sections 3-4 |
| 4 | Terminal rides cannot silently return to active status. | 04 section 5 |
| 5 | Only an eligible, associated, approved Driver with a valid vehicle is assigned; offer acceptance cannot take over another active assignment. | 04 sections 6-7 |
| 6 | Reassignment preserves the previous assignment and status history. | 04 section 7 |
| 7 | Only the assigned Driver can arrive, start and complete; arrival is inside the pickup radius. | 04 sections 8-10 |
| 8 | Completion is idempotent, telemetry-bounded and payment-decoupled. | 04 sections 9-10 |
| 9 | Cancellation is stage-aware, atomically audited, withdraws offers and publishes to refunds/dispatch. | 04 section 10 |
| 10 | Operator/Fleet/Admin access is resource-scoped; PII is masked. | 05 |
| 11 | Critical integrations are reliable and observable. | 04 section 13, 07 |
| 12 | The documented API matches the code. | 03, `Implementation guide for frontend/09-rides-and-dispatch/` |
