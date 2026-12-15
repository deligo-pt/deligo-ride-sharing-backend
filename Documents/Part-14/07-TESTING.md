# Part 14 - Testing

## 1. Suites

| Command | Coverage |
|---|---|
| `npm run test:part14` | 20 Part 14 service/HTTP/Socket checks: GEO discovery + stale/offline cleanup, radius expansion, eligibility/Operator/association/Vehicle/category/capacity/service-area filters, offer delivery/own-offer/reject/duplicate response/timeout/expiry, simultaneous accept race, takeover protection in assigned/arriving/arrived, eligibility change between offer/accept + ongoing ride safety, authorized reassignment + IN_PROGRESS protection, optional configured driver-cancellation reassignment, cancellation sync + cancel/accept race, durable start recovery + duplicate event delivery, Redis failure safe mode + socket failure durable offer, outbox false-publish/retry/requeue, Socket.IO authenticated offer ack + unauthorized room join, Admin RBAC/history/retry strictness/stop dispatch/audit, exhaustion NO_DRIVER_FOUND/EXPIRED, maintenance idempotency. |
| `npm run test:part13` | Part 13 regression suite (all prior checks) including takeover, outbox reliability, cancellation withdrawal/privacy, idempotency, arrival/fare validation. |
| `npm run test:dispatch-integration` | Part 10 dispatch eligibility integration regression (22 checks). |
| `npm run test:postman:part14` | Newman run of the Part 14 Postman folder. |
| `npm run postman:verify:part14` | Duplicate/required-endpoint audit for Part 14 Postman folder/environment. |
| `npm run test:postman:full` | Full unified Postman regression across Parts 1-14. |

## 2. Test environment

All integration tests require a **local throwaway PostgreSQL database** whose name starts with
`throwaway` and local Redis; the guard refuses any non-local/non-throwaway target and blocks external
providers. Exact setup is the same as Part 13:

```bash
export NODE_ENV=development
export DATABASE_URL="postgresql://postgres:postgrespassword@127.0.0.1:5433/throwaway_part14?schema=public"
export DIRECT_URL="$DATABASE_URL"
npx prisma migrate deploy
npm run seed:dev
npm run test:part14
```

## 3. Required Part 14 test categories (§16)

- Nearby GEO discovery, radius expansion, stale/offline filtering — `test:part14`.
- Eligibility, Operator, association, Vehicle, category, capacity, service area — `test:part14`.
- Offer delivery, own-offer authorization, reject, timeout, expiry, duplicate response — `test:part14`.
- Two simultaneous accepts: exactly one assignment — `test:part14`.
- Second Driver cannot take over in `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` — `test:part14`.
- Driver becomes ineligible between offer and accept; ongoing ride not cancelled — `test:part14`.
- Authorized reassignment works; optional configured driver-cancellation reassignment; `IN_PROGRESS` protected — `test:part14`.
- Cancellation withdraws offers; cancel/accept race safe — `test:part14`.
- Worker crash after Ride commit before dispatch start recovers — `test:part14`.
- Redis failure/restart, Socket delivery failure, outbox retry, duplicate event delivery — `test:part14`.
- Cross-Operator/Fleet access and unauthorized Socket.IO room join — `test:part14` (Socket room) plus
  Part 13 access regression and Admin RBAC checks.
- Admin APIs, strict retry rules, stop dispatch only, audit — `test:part14` (including exhaustion).

## 4. Quality gates

- `npx prisma validate` / `npx prisma generate`
- `npx prisma migrate deploy` on throwaway database
- `npm run type-check`, `npm run lint` (0 errors), `npm run build`
- Relevant test suites and Newman full collection run

Newman/Postman runner uses a temp folder removed after the run; no scratch/temp files remain.
