# Part 13 - What I Did

## 1. Delivered

- **Database foundation:** canonical `RideStatus`, extended `Ride`, `RideStatusHistory`,
  `RideAssignment`, `RideIdempotencyRecord`, `RideEventOutbox` and platform `AuditLog`; constraints,
  indexes and a forward-only migration with backfills.
- **Ride creation:** authenticated customer, nested/flat locations, coordinate and capacity rules,
  service-area and payment readiness, unique reference, Part 16 quote snapshot, promo handling,
  idempotent replay/rejection, initial history and dispatch start.
- **Central lifecycle:** one transition service with the matrix, terminal protection, role checks,
  optimistic concurrency and immutable history.
- **Assignment:** centralized eligibility, Operator association/licence, vehicle assignment/approval,
  online/conflict checks, database-level double-assignment protection, reassignment history and
  `NO_DRIVER_FOUND`/`EXPIRED` outcomes.
- **Driver operations:** arriving, arrived, start and complete, with assigned-Driver checks,
  duplicate start protection, location snapshots, events, socket updates and notifications.
- **Completion:** final distance/duration/fare, `COMPLETED`, history, rating eligibility, referral
  qualification, receipt and events. Fully idempotent and payment-decoupled.
- **Cancellation:** Customer, Driver and Admin workflows, stage rules, exceptional IN_PROGRESS
  approval, actor/reason/fee storage, assignment close, promo release, dispatch/refund events and
  audit logging.
- **Role APIs:** Customer, Driver, Operator, Fleet Manager and Admin routes, resource-level IDOR
  protection, PII masking and permission-scoped Fleet Manager reads.
- **Observability:** structured JSON logs, in-memory metrics + Admin metrics endpoint
  (`averageAssignmentTimeMs`, `dispatchIntegrationFailures`, `outboxPublishingFailures`,
  `completionFailures`, `downstreamFailures`) and a scheduled outbox retry.
- **Maintenance sweep:** a minute-level BullMQ worker closes stale `SEARCHING` rides as
  `NO_DRIVER_FOUND`/`EXPIRED` and retries the ride outbox.
- **Full lifecycle coverage:** scheduled activation/expiry and SOS escalation now go through
  `RideLifecycleService` and write immutable history; recurring creation records `CREATE`.
- **Location metadata:** `pickupPlaceReference`, `pickupMetadata`, `dropoffPlaceReference` and
  `dropoffMetadata` are persisted and returned to participants/Admin.
- **Tests and docs:** 32 Part 13 checks, including mid-search document expiry, notification
  failure, completion downstream event failure/recovery, and a 43-request Newman folder; audit
  script, Part 13 documents, frontend guides and workflow updates.

## 2. Boundaries respected

| Concern | Owner |
|---|---|
| Matching strategy / offers | Part 14 Dispatch |
| GPS history / live tracking | Part 15 |
| Fare algorithm | Part 16 Pricing |
| Payment processing/settlement | Part 17 |
| Refund/fee calculation | Cancellation & Refund |
| Earnings/payout | Driver Earnings |
| Notification delivery | Part 11/Notification |
| Ratings | Review module |

Ride Management coordinates these through services/events and stores only the references it owns.

## 3. Reconciliation with earlier parts

- `SCHEDULED` is retained as a pre-dispatch state for recurring rides.
- `ACCEPTED` is retained and treated as `DRIVER_ASSIGNED` for old rows; new assignments write the
  canonical value.
- `EMERGENCY` remains the safety overlay set by the SOS flow.
- Existing endpoints (`/rides/request`, `PATCH /rides/:id/accept`, `PATCH /rides/:id/status`,
  `PATCH /rides/:id/admin-cancel`) still work by delegating to the Part 13 services.

## 4. Trade-offs

- **In-process outbox transport.** The outbox is durable and retryable, but this monolith publishes
  in-process. External consumers can poll `ride_event_outbox`; a dedicated worker can be added
  without changing the contract.
- **Scheduled rides** keep the existing worker and `SCHEDULED` state rather than being refactored
  into `REQUESTED` + a flag, to avoid breaking recurring rides.
- **PII masking for Operators** rounds coordinates rather than hiding addresses, because operational
  monitoring needs approximate locations but not exact customer data.
- **Cancellation fee** is only a reference; financial calculation stays with the refund module.

## 5. Verification

See [07 - Testing](./07-TESTING.md) for the exact commands and results. The final gate includes
build, both TypeScript projects, lint, Prisma validation, a clean-database migration, safe,
integration and Postman regressions.
