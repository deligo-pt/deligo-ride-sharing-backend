# Part 14 - What I Did

## 1. Delivered

- **Schema & migration:** added `dispatch_sessions`, `dispatch_attempts`, `dispatch_history`,
  `dispatch_event_outbox`, `domain_event_inbox`; evolved existing `ride_offers` with full Part 14
  lifecycle/delivery/expiry fields and migrated legacy `ACTIVE` to `SENT`; added partial unique
  active-session index and outbox claim lease for Part 13 `ride_event_outbox`.
- **Part 13 integration fixes:** assignment offer validation now requires an unexpired `SENT` offer;
  reassignment clears stale arrival timestamps and reconciles previous Driver availability through
  `EligibilityService.resumeAvailabilityAfterRide`; duplicate event enqueue in a transaction no
  longer aborts PostgreSQL; cancellation withdraws offers/attempts and closes dispatch sessions in
  the same transaction; stale-search terminal authority delegated to Part 14; scheduled ride
  activation commits `SEARCHING` and hands off to durable Part 14 dispatch; outbox claim leases and
  runtime transports wired in server/worker bootstraps.
- **Discovery/availability:** reusable Redis GEO + heartbeat/location freshness, configurable radius
  expansion/rounds, DB-authoritative eligibility/Operator/association/Vehicle/category/capacity/
  service-area/online/no-conflict filters, deterministic ranking (optional ETA), Redis outage safe
  degraded mode, stale presence cleanup, Driver status/availability APIs.
- **Offers & Driver APIs:** durable `PENDING -> SENT` offers, Socket.IO authenticated
  `driver_dispatch_{driverProfileId}` room with ack/delivery tracking, own-offer authorization,
  accept/reject/reject-reason/duplicates/timeout/expiry, durable offer retrieval after socket failure,
  reservation via offer expiry + DB constraints + Redis TTL mirror (no separate table).
- **Assignment/reassignment/cancellation:** Part 14 accept orchestrates Part 13 atomic assignment
  (one winner under concurrent accepts), competing offers/attempts withdrawn, authorized
  pre-pickup reassignment with history/audit/notifications/previous Driver reconciliation/new round,
  `IN_PROGRESS` protected, cancellation/terminal sync including late-accept rejection and idempotency.
- **Reliability:** durable dispatch start/recovery, idempotent event consumer/inbox, offer expiry and
  pending-delivery recovery, stuck-session reconciliation, eligibility-change reconciliation, outbox
  retry/requeue without false `PUBLISHED`, maintenance worker/scheduler wired in server/worker.
- **Admin APIs:** exact §12 endpoints for sessions list/details, ride attempts, strict active-
  `SEARCHING` retry, stop-dispatch-only; RBAC and audit logs; no extra endpoints added.
- **Tests/docs/Postman:** `scripts/test-part14-dispatch.ts` (`npm run test:part14`), updated Part 13
  and dispatch integration regressions, Part 14 docs, workflow, frontend implementation guide,
  Postman folder/runner/verifier and no duplicate collection artifacts.

## 2. Boundaries preserved

Part 13 owns Ride status/history, final assignment transaction, cancellation and PricingService.
Part 14 reuses `RideOffer`, `RideAssignment`, `RideStatusHistory`, centralized `EligibilityService`
and Part 13 terminal transition helpers. Part 14 adds no second assignment engine, offer table,
pricing logic, or conflicting stale-search sweep.

## 3. Optional configuration decisions

All 10 business-decision parameters are configurable; defaults are documented in
`02-CONFIGURATION-AND-SEED.md`. Optional ETA ranking, push fallback, automatic Driver-cancellation
reassignment and persistent reservations are disabled/omitted by default; no unapproved business
value is hardcoded.
