# Part 14 - Workflows

## 1. Dispatch lifecycle

0. Prepaid-only: a ride reaches `SEARCHING` only once its payment is authorized or captured.
   Dispatch refuses an unpaid ride (`DISPATCH_NOT_RETRYABLE`).
1. Part 13 commits the Ride in `SEARCHING` and writes durable `RIDE_REQUESTED` /
   `RIDE_SEARCH_STARTED` outbox rows. Scheduled ride activation now commits `SCHEDULED -> REQUESTED ->
   SEARCHING` before handing off.
2. A durable dispatch-start event/job is recorded/consumed. `startDispatchForRide` creates or resumes
   one active `DispatchSession` (partial unique index per Ride) and emits `dispatch.started`.
3. Discovery queries Redis GEO around pickup within the current round radius.
4. Candidates are filtered against PostgreSQL and centralized services: active account, DB online,
   no conflicting active Ride/assignment/offer, no live offer, active association/approved Operator,
   approved vehicle/documents, requested type/category, capacity, service area and fresh location.
5. Candidates are ranked by pickup distance (optional reliable ETA secondary), deterministic
   tie-break by `driverProfileId`, bounded to configured batch size.
6. Pre-offer authoritative eligibility gate (`DispatchEligibilityService.gateCandidates`) rejects
   ineligible candidates, cleans stale Redis presence and audits.
7. `createPendingDispatchOffer` persists `RideOffer(PENDING)` + `DispatchAttempt(PENDING)` atomically
   (advisory lock per Ride + DB constraints). `deliverDispatchOffer` attempts the authenticated
   Driver Socket.IO room, then transitions the offer to `SENT` with `expiresAt` and delivery status;
   it keeps the durable offer even when socket delivery fails.
8. Driver accepts, rejects or times out. Offer transitions are conditional/guarded and idempotent.
9. On accept Part 14 validates own offer, status/expiry, Ride state, no active assignment,
   availability and authoritative eligibility, then calls Part 13 `assignDriver`
   (`requireOffer: true`). Part 13 owns the transaction, version guard, unique constraints, history
   and eligibility revalidation inside the transaction.
10. On success Part 13 accepts the winner offer and withdraws competing offers; Part 14 reconciles
    `DispatchAttempt`/`DispatchSession` (`ASSIGNED`), releases reservations, emits accepted/withdrawn
    events and notifies Customer/Drivers.
11. On reject/timeout Part 14 persists the outcome, releases the reservation and continues within
    configured round/duration limits.
12. If exhausted, Part 14 requests Part 13's authorized `NO_DRIVER_FOUND` (no offers ever) or
    `EXPIRED` (offers existed) transition. Part 13's legacy maintenance sweep delegates to the same
    Part 14 authority, so there is no competing terminal decision.

## 2. State machines

### DispatchSession
```text
PENDING -> SEARCHING -> OFFER_SENT -> WAITING_FOR_RESPONSE -> ASSIGNED
                                  \-> SEARCHING (reject/timeout/eligibility continue)
SEARCHING/REASSIGNING -> NO_DRIVER_FOUND | CANCELLED | FAILED
```
Terminal states are final. Every transition is a guarded `updateMany` on the previous status plus a
`DispatchHistory` row in the same transaction. A new session epoch is created for retry/reassignment;
`REASSIGNING` is reserved for reassignment sessions.

### RideOffer / DispatchAttempt
```text
PENDING -> SENT -> ACCEPTED | REJECTED | TIMED_OUT | WITHDRAWN | FAILED
```
`PENDING` = persisted before delivery; `SENT` = delivery attempted and offer acceptable until
`expiresAt`; terminal outcomes are final. `ACCEPTED`/`REJECTED`/`TIMED_OUT`/`WITHDRAWN`/`FAILED`
responses are duplicate-safe (idempotent success where required; conflicting responses return
409).

## 3. Concurrency & invariants

- Exactly one ACTIVE `RideAssignment` per Ride (Part 13 partial unique index + guarded update).
- Normal Driver accept never replaces an existing active assignment (`RIDE_ALREADY_ASSIGNED`).
- Terminal/cancelled Ride cannot receive a new assignment.
- Two simultaneous accepts: Part 13 transaction/constraints produce exactly one winner; loser
  receives conflict/already-assigned and the Ride is unchanged.
- Redis reservation is not final assignment authority; `RideOffer.expiresAt/status`, DB constraints
  and Part 13 assignment are.
- Every job, event consumer and response handler is idempotent/multi-worker safe.

## 4. Reassignment

Authorized pre-pickup reassignment (`reassignRideWithNewDispatch` or Admin direct reassignment):

1. Part 13 verifies permission and Ride state (`DRIVER_ASSIGNED`/`DRIVER_ARRIVING`/`DRIVER_ARRIVED`;
   never `IN_PROGRESS`/terminal).
2. Records actor/reason in history/audit (`RIDE_ASSIGNMENT_RELEASED` or `RIDE_REASSIGNED`).
3. Closes previous assignment as `REASSIGNED`, clears driver/vehicle/operator and stale
   `driverArrivingAt`/`arrivedAt`.
4. Reconciles previous Driver availability via `EligibilityService.resumeAvailabilityAfterRide`
   (honours `resumeOnlineAfterRide` + standing eligibility).
5. Starts a new DispatchSession/round, excluding the previous Driver where appropriate
   (`previousDriverProfileId`).
6. Notifies Customer and affected previous/new Drivers.

Optional `DISPATCH_AUTO_REASSIGN_CASES=DRIVER_CANCELLATION` makes a pre-pickup Driver cancellation
start this reassignment flow instead of cancelling the Ride; default policy keeps Part 13
cancellation unchanged.

## 5. Cancellation & terminal synchronization

Inside Part 13's cancellation transaction, `syncDispatchCancellationInTx` marks active sessions
`CANCELLED`, withdraws all outstanding `RideOffer` rows and `DispatchAttempt` rows, records history
and emits `DRIVER_OFFER_WITHDRAWN` / `dispatch.failed` events. Post-commit Part 14 clears Redis
reservation/presence keys and Part 13 notifies offered Drivers. Late accepts are rejected
(`INVALID_RIDE_STATUS`/`OFFER_*`) and repeated cancellation events are idempotent. For
`NO_DRIVER_FOUND`/`EXPIRED`, Part 14 stops dispatch and closes/cleans state through the same
transactional helpers.

## 6. Reliability & recovery

- **Durable dispatch start:** outbox event consumer + `recoverUnstartedDispatchRides` scan committed
  `SEARCHING` Rides without active sessions (crash after Ride commit before dispatch start) and
  start/resume idempotently. Admin-stopped/failed/cancelled sessions are not auto-restarted.
- **Offer delivery recovery:** `recoverPendingDispatchOffers` re-delivers durable `PENDING` rows
  after worker crashes without creating duplicate offers (unique Ride+Driver + attempt session).
- **Offer expiry:** `expireDueDispatchOffers` + periodic maintenance transitions due offers to
  `TIMED_OUT`, releases reservation and continues dispatch; guarded against accept/timeout races.
- **Stuck-session recovery:** maintenance advances active sessions whose `nextActionAt` elapsed or
  whose lease/updatedAt is stale.
- **Availability cleanup:** stale Redis GEO/heartbeat/location presence is removed.
- **Eligibility reconciliation:** active offers for Drivers who became ineligible are withdrawn and
  dispatch continues; an already-assigned/ongoing Ride is never automatically cancelled.
- **Outbox:** both Part 13 and Part 14 outboxes claim rows with leases, never mark `PUBLISHED` without
  successful transport delivery, and requeue recoverable `FAILED` rows after cooldown. Redis stream
  transport publishes dispatch events; duplicate delivery is guarded by `DomainEventInbox` and
  idempotent transitions.
- **Redis outage:** discovery fails closed, records the failure, schedules a bounded retry and never
  performs an unsafe assignment; drivers/offers persisted in PostgreSQL remain authoritative.
- **Socket delivery failure:** durable offer remains retrievable via REST and expirable/acceptable
  until expiry; optional push fallback is off by default.

## 7. Background jobs

`src/queues/dispatch-maintenance.worker.ts` (BullMQ scheduler id `dispatch-maintenance-schedule`,
configurable interval) runs:

1. offer expiry + continuation
2. pending offer delivery recovery
3. stuck-session recovery
4. unstarted dispatch recovery
5. eligibility-change reconciliation
6. stale presence cleanup
7. dispatch outbox requeue/flush

Part 13 ride maintenance continues outbox retry and delegates stale-search finalization to Part 14.
