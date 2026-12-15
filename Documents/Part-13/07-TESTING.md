# Part 13 - Testing

## 1. Suites

| Command | Coverage |
|---|---|
| `npm run test:part13` | 42 Part 13 service/HTTP checks (creation, idempotency including expired fare-cache replay, lifecycle, takeover protection, arrival radius, fare telemetry bounds, assignment/offer withdrawal, cancellation privacy and atomic audit, RBAC, outbox retry/backoff/requeue, maintenance sweep, scheduled/safety history, metadata, metrics, document expiry, notification failure, completion downstream failure). |
| `npm run test:ride` | Pre-Part-13 ride billing end-to-end, kept green. |
| `npm run test:driver-eligibility` | 55 eligibility/scheduled/acceptance/concurrency checks. |
| `npm run test:dispatch-integration` | 22 Part 10 dispatch checks. |
| `npm run test:parts6-10-hardening` | 17 audit-hardening checks. |
| `npm run test:postman:part13` | Newman run of the Part 13 Postman folder (46 requests, 49 assertions). |
| `npm run postman:verify:part13` | Duplicate audit and required-endpoint check. |
| `npm run test:postman:full` | Full unified Postman regression. |

## 2. Part 13 test categories

| Specification category | Covered by |
|---|---|
| Ride creation (valid/invalid/duplicate/concurrent/payment/service area) | `test:part13` 13B checks |
| Lifecycle (valid/invalid/terminal) | `test:part13` 13C checks |
| Driver assignment (eligible/ineligible/concurrent/reassignment/no-driver/expired) | `test:part13` 13D checks |
| Arrival/start/completion (duplicate start/completion, payment decoupling) | `test:part13` 13E/F checks |
| Arrival radius (inside/outside/missing, last-known fallback) | `test:part13` 13E checks |
| Final telemetry bounds (negative, hard cap, estimate deviation, normal fare) | `test:part13` 13F check |
| Cancellation (Customer/Driver/Admin/exceptional/duplicate) | `test:part13` 13G checks |
| Cancellation privacy projection and atomic Admin audit | `test:part13` 13G checks |
| Offer withdrawal on cancellation and offered-Driver handoff | `test:part13` 13G check |
| Authorization (IDOR, Operator, Fleet permission/membership, Admin) | `test:part13` 13H checks |
| Reliability (no transport, outbox failure/backoff, retry, requeue after limit, duplicate events, downstream failure) | `test:part13` outbox + maintenance checks; completion check |
| Maintenance sweep (no-driver vs expired) | `test:part13` 13I sweep check |
| Scheduled and SOS lifecycle history | `test:part13` 13I scheduled/safety checks |
| Mid-search Operator/Vehicle invalidation | `test:part13` 13I check |
| Concurrent cancel vs assignment | `test:part13` 13I check |
| Mid-search document expiry | `test:part13` 13I check |
| Notification failure during completion | `test:part13` 13I check |
| Completion downstream event failure + recovery | `test:part13` 13I check |

## 3. How to run safely

```bash
# throwaway PostgreSQL + local Redis are mandatory
export DATABASE_URL="postgresql://postgres:postgrespassword@127.0.0.1:5433/throwaway_part13?schema=public"
export DIRECT_URL="$DATABASE_URL"
export NODE_ENV=development

npx prisma migrate deploy
npm run seed:dev
npm run test:part13
```

The guard refuses a non-local host, a non-`throwaway` database name, a non-development environment
and a remote Redis.

The **full Postman regression** must start from a freshly migrated and seeded throwaway database.
Earlier folders intentionally terminate/replace the seeded Driver's vehicle assignment; Part 13
creates its own isolated eligible fixture, but the pre-existing folder 03 vehicle check still expects
the seed to be intact.

## 4. Cleanup

Every Part 13 test creates its own customer, Operator, Driver and Vehicle fixtures and removes them
in a `finally` block. Ride history, outbox rows, assignments, idempotency records and offers are
deleted with the ride. The seeded Driver's availability is restored after the Postman runner.

## 5. Gate results

| Gate | Result |
|---|---|
| `npm run build` | passes |
| `npx tsc --noEmit` | passes |
| `npx tsc -p tsconfig.scripts.json --noEmit` | passes |
| `npm run lint` | passes (warnings only, matching the repository baseline) |
| `npx prisma validate` | passes |
| Migration on an empty throwaway database | passes, including `part13_offer_withdrawal` |
| `npm run test:part13` | 42 checks, 0 failures |
| `npm run test:safe` | passes |
| `npm run test:integration` | passes |
| `npm run test:postman:part13` | 46 requests, 49 assertions, 0 failures |
| `npm run test:postman:full` | 279 requests, 697 assertions, 0 failures |
| `npm run postman:verify:part13` | 46 requests, no duplicates |
