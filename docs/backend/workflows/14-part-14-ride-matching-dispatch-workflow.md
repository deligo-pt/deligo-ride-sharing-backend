# Part 14 - Ride Matching & Dispatch System Workflow

> **Source of truth:** verified against `src/modules/dispatch/`, `prisma/schema/dispatch.prisma`,
> `prisma/schema/rides.prisma`, `prisma/migrations/20261215090000_part14_dispatch/`,
> `src/queues/dispatch-maintenance.worker.ts`, `src/sockets/` and `src/modules/ride/` on
> `part-14-by-mesbah`.

Part 14 matches a committed `SEARCHING` Ride (Part 13) to an eligible available Driver, manages
time-limited durable offers, orchestrates Driver accept/reject/timeout, and invokes Part 13's atomic
assignment operation for the one winner. It does not duplicate Part 13 lifecycle/assignment/
cancellation/PricingService, centralized EligibilityService, or the `RideOffer`/`RideAssignment`
tables.

Detailed backend docs: [Part 14 README](../modules/Part-14/README.md).

---

## 1. Actors

| Actor | What Part 14 lets them do |
|---|---|
| Customer | Requests/cancels Ride via Part 13; receives assignment updates; no matching control. |
| Driver | Manages own availability; reads own active offers/status; accepts/rejects only own offers. |
| TVDE_OPERATOR | Views ride/dispatch-related records within authorized Operator scope through existing Part 13 ride APIs; no extra Part 14 endpoint surface. |
| FLEET_MANAGER | Same, with active membership + `DRIVER_VIEW`. |
| ADMIN | Inspects sessions/attempts, authorizes retry/stop dispatch and direct reassignment. |
| SUPER_ADMIN | Same as Admin plus global configuration/audit access. |
| DISPATCH / SYSTEM | Session orchestration, offer delivery/expiry, terminal outcome requests, reconciliation jobs. |

---

## 2. Ownership boundary

| Concern | Authoritative owner | Part 14 responsibility |
|---|---|---|
| Ride creation/status/history | Part 13 | Consume committed `SEARCHING`, request authorized transitions only |
| Driver eligibility | EligibilityService | Validate before offer and again immediately before assignment |
| Driver/Operator/Vehicle/association/assignment records | Existing domain services | Read via established services/DB checks |
| Nearby discovery | Part 14 | Redis GEO + freshness/availability filtering |
| Matching/ranking | Part 14 | Filter + distance-first ranking (optional ETA secondary) |
| Offer lifecycle | Part 14 | Create/send/accept/reject/expire/withdraw on existing `RideOffer` |
| Driver reservation | Part 14 | Durable `RideOffer.expiresAt`/status + DB constraints + Redis TTL mirror |
| Final Ride assignment | Part 13 | Call protected `assignDriver` transaction |
| Reassignment authorization | Part 13 | Release/reassign through Part 13, then new session/round |
| Ride cancellation | Part 13 | Stop dispatch, withdraw offers/attempts, release reservations |
| Trip location | Existing integration / Part 15 | Use fresh available data only |
| Fare/payment | PricingService / later Parts | No financial logic |

---

## 3. Dispatch lifecycle

```mermaid
stateDiagram-v2
    [*] --> SEARCHING: dispatch.started / session created
    SEARCHING --> OFFER_SENT: persist PENDING offer
    OFFER_SENT --> WAITING_FOR_RESPONSE: Socket delivered / expiresAt set
    WAITING_FOR_RESPONSE --> ASSIGNED: accept + Part 13 assignDriver
    WAITING_FOR_RESPONSE --> SEARCHING: reject / timeout / ineligible
    SEARCHING --> SEARCHING: radius expansion / retry
    SEARCHING --> NO_DRIVER_FOUND: rounds/duration exhausted or cancelled stop
    SEARCHING --> ASSIGNED: accepted in legacy/direct flow
    WAITING_FOR_RESPONSE --> CANCELLED: ride cancelled / admin stop
```

Offer/Attempt states: `PENDING -> SENT -> ACCEPTED | REJECTED | TIMED_OUT | WITHDRAWN | FAILED`.
Delivery tracking: `PERSISTED -> DELIVERY_ATTEMPTED -> DELIVERED -> ACKNOWLEDGED` or
`DELIVERY_FAILED`.

Every session/offer/attempt transition is a guarded update with a `DispatchHistory` row and durable
outbox event. Partial unique index `dispatch_sessions_one_active_per_ride` enforces one active session
per Ride.

Invariants:
- exactly one authoritative active `RideAssignment` (Part 13);
- a normal Driver accept never replaces an existing active assignment (`RIDE_ALREADY_ASSIGNED`);
- terminal/cancelled Ride cannot receive a new assignment;
- Redis reservation is not assignment authority;
- every job/event consumer/response handler is idempotent.

---

## 4. Discovery, filtering, ranking

1. Redis GEO (`active_drivers`, preserving existing Part 10 convention) searches pickup within the
   current round radius (`min(initial + step*(round-1), max)`).
2. Freshness: heartbeat + timestamped `driver:location:{driverUserId}` must be alive.
3. Mandatory filters: DB online (`isAvailable`), active account/profile, no conflicting active
   Ride/live offer/reserved Driver, authoritative EligibilityService (approved active Operator,
   active association, valid vehicle assignment/documents/licence/type), category, capacity and
   configured service area.
4. Ranking: pickup distance ascending; optional reliable ETA secondary when
   `DISPATCH_RANKING_MODE=DISTANCE_ETA`; deterministic tie-break by `driverProfileId`; bounded batch.
5. Redis is a discovery/performance layer; PostgreSQL and centralized EligibilityService decide.
6. Stale Redis candidates are reconciled/idempotently cleared when observed.
7. Redis outage is fail-closed: no unsafe assignment; session schedules bounded retry until max
   duration.

Filters/values are configured in `dispatchRuntimeConfig` / env (see
[Part 14 Configuration](../modules/Part-14/02-CONFIGURATION-AND-SEED.md)).

---

## 5. Offer lifecycle

```mermaid
sequenceDiagram
    participant API as Dispatch Engine
    participant DB as PostgreSQL
    participant S as Socket.IO Driver room
    participant D as Driver App
    participant R13 as Part 13 Ride
    API->>DB: tx: RideOffer PENDING + DispatchAttempt PENDING + history/outbox
    API->>S: emit driver_offer (after commit)
    S-->>D: driver_offer(payload), optional ack
    API->>DB: tx: RideOffer SENT + expiresAt + deliveryStatus; attempt SENT
    D->>API: POST /driver/dispatch/offers/:offerId/accept
    API->>API: own offer, SENT, unexpired, ride state, no assignment, eligibility
    API->>R13: assignDriver(requireOffer, source DISPATCH)
    R13->>DB: guarded tx: assignment, ride status/history, winner ACCEPTED, others WITHDRAWN
    API->>DB: session ASSIGNED, attempts reconciled, accepted/withdrawn events
    API->>D: notify Customer/Driver/withdrawn Drivers
```

- Socket delivery failure keeps the durable offer retrievable via `GET /driver/dispatch/offers` and
  acceptable/expirable until `expiresAt`. Delivery status distinguishes persisted, attempted,
  delivered, acknowledged and failed. Optional push fallback is off by default.
- Reject persists `REJECTED` + reason (idempotent duplicate success), releases reservation and
  continues dispatch.
- Timeout/expiry marks `TIMED_OUT` idempotently, releases reservation and continues.
- Accepting an expired/late/withdrawn/competing offer never mutates the Ride.
- Two simultaneous accepts are serialized by Part 13's guarded assignment transaction/constraints;
  exactly one succeeds.

Driver endpoints:
`GET /driver/dispatch/offers`, `POST /driver/dispatch/offers/:offerId/accept`,
`POST /driver/dispatch/offers/:offerId/reject`, `GET /driver/dispatch/status`,
`PATCH /driver/dispatch/availability` (all `/api/v1`).
Compatibility: `PATCH /rides/:id/accept` delegates to the same Part 14 accept flow.

Socket.IO:
- handshake verified token/session; auto-join `user_{userId}`, `session_{sessionId}`;
- Driver additionally joins server-derived `driver_dispatch_{driverProfileId}`;
- server -> client `driver_offer` with minimal offer payload and optional ack;
- unauthorized `join_ride` denied.

---

## 6. Assignment & reassignment

Part 13 `assignDriver` owns transaction, version guard, unique constraints, status/history and
eligibility revalidation; Part 14 orchestrates acceptance and reconciliation.

Authorized pre-pickup reassignment:
1. Verify permission/Ride state through Part 13 (`DRIVER_ASSIGNED`/`DRIVER_ARRIVING`/
   `DRIVER_ARRIVED`; `IN_PROGRESS` never reassigned).
2. Record actor/reason (history + audit).
3. Close/release previous assignment through Part 13.
4. Clear stale arrival timestamps and reconcile previous Driver availability via
   `EligibilityService.resumeAvailabilityAfterRide`.
5. Start new DispatchSession/round excluding previous Driver when appropriate.
6. Notify Customer and affected previous/new Drivers.

Existing `POST /admin/rides/:rideId/reassign` remains the authorized direct Admin boundary (fixed
arrival/availability/audit/notification). Optional
`DISPATCH_AUTO_REASSIGN_CASES=DRIVER_CANCELLATION` makes a pre-pickup Driver cancellation start a
new dispatch round instead of cancelling; default is off.

---

## 7. Cancellation, terminal states & synchronization

When Part 13 cancels a Ride, inside the same transaction Part 14:
- marks active DispatchSession `CANCELLED` (metadata/admin stop when applicable);
- withdraws every outstanding `RideOffer` and `DispatchAttempt`;
- enqueues `DRIVER_OFFER_WITHDRAWN` / `dispatch.failed` events;
- post-commit releases Redis reservation/presence keys and notifies offered Drivers.

Late accepts are rejected; repeated cancellation events are safe. For `NO_DRIVER_FOUND`/`EXPIRED`,
Part 14 stops dispatch and releases state. Part 14 is the single exhaustion authority deciding
`NO_DRIVER_FOUND` (no offers) vs `EXPIRED` (offers existed) and invokes Part 13's authorized
`markNoDriverFound`/`markExpired`; Part 13's legacy maintenance sweep delegates to Part 14 rather
than competing.

---

## 8. Admin APIs

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/admin/dispatch/sessions` | List sessions (page/limit/status/rideId) |
| GET | `/api/v1/admin/dispatch/sessions/:sessionId` | Session details + attempts/offers/history |
| GET | `/api/v1/admin/dispatch/rides/:rideId/attempts` | Ride attempt history |
| POST | `/api/v1/admin/dispatch/rides/:rideId/retry` | Authorized retry for active SEARCHING Ride only; terminal Ride never reopened |
| POST | `/api/v1/admin/dispatch/rides/:rideId/cancel` | Stop dispatch only; Ride status untouched; idempotent |

Retry/stop are audited (`DISPATCH_RETRIED`, `DISPATCH_STOPPED`). Driver/other roles receive 403.

---

## 9. Durable start, events, outbox, recovery

- Prepaid-only: Part 13 moves a Ride to `SEARCHING` only after payment; dispatch refuses an unpaid Ride.
- Part 13 commits Ride `SEARCHING` + outbox rows (`RIDE_REQUESTED`, `RIDE_SEARCH_STARTED`). Part 14
  event consumer (`DomainEventInbox` dedupe) and `recoverUnstartedDispatchRides` start/resume a
  session idempotently after crashes.
- Scheduled rides commit `REQUESTED -> SEARCHING` (paid rides only) before handoff; no direct local discovery loop.
- Part 13 outbox transport registered at server/worker bootstrap and invokes the idempotent Part 14
  consumer; Part 14 outbox publishes to Redis stream `deligo:dispatch-events`. Rows become
  `PUBLISHED` only after successful transport delivery; missing transport keeps retryable state;
  recoverable `FAILED` rows requeue after cooldown; multi-worker claim leases prevent concurrent
  publishing.
- Background `dispatch-maintenance` worker (configurable interval) runs offer expiry, pending offer
  delivery recovery, stuck-session recovery, unstarted dispatch recovery, eligibility-change
  reconciliation (withdraws unsafe pending offers; never cancels ongoing Ride), stale presence
  cleanup and dispatch outbox retry/requeue. All operations idempotent/multi-worker safe.

Suggested dispatch events: `dispatch.started`, `driver.offer.created`, `driver.offer.sent`,
`driver.offer.accepted`, `driver.offer.rejected`, `driver.offer.expired`, `driver.offer.withdrawn`,
`dispatch.failed`, `dispatch.restarted`, `driver.eligibility.changed`, `driver.availability.changed`.
Part 13 supplies `ride.requested` / assign lifecycle events.

---

## 10. Failure & recovery matrix

| Scenario | Behavior |
|---|---|
| No eligible Driver | Expand search rounds/radius bounded by config; then Part 13 `NO_DRIVER_FOUND` |
| Reject/timeout | Persist outcome, release reservation, continue |
| Expired/late accept | Reject without changing Ride |
| Two Drivers accept | Exactly one succeeds via Part 13 transaction/constraints |
| Driver becomes ineligible | Block offer/assignment, withdraw pending offer, continue; ongoing ride stays |
| Redis unavailable | Fail-closed/degraded retry; no unsafe assignment; authoritative DB intact |
| Socket delivery fails | Durable offer remains retrievable/acceptable/expirable |
| Worker crashes | Durable session/offers/PENDING delivery recovered idempotently without duplicates |
| Ride cancelled | Withdraw offers/attempts, cancel session, release reservations, reject late accept |
| Assignment conflict | Never overwrite assigned Driver |
| Outbox transport fails | Keep retryable state; never falsely PUBLISHED; requeue recoverable FAILED |

---

## 11. Security, observability, configuration

- Own-offer ownership, expiry/cancellation checks, Admin RBAC, authenticated server-derived Socket
  rooms, minimal offer PII, audit privileged retries/stops/reassignments, correlation IDs across
  Ride/Dispatch.
- Structured JSON logs and metrics: dispatch count, successful assignment rate, average assignment
  time, no-driver count, accept/reject/timeout rates, retry/reassignment, stale location exclusions,
  worker errors, outbox backlog, reservation cleanup.
- All 10 business-decision parameters configurable via env/dispatch config; defaults documented in
  [Part 14 Configuration](../modules/Part-14/02-CONFIGURATION-AND-SEED.md). No unapproved values hardcoded.
- Optional ETA ranking, push fallback, automatic Driver-cancellation reassignment and persistent
  reservation table disabled/omitted by default.

---

## 12. Related workflow files

- [Part 9 - Driver Eligibility](./09-part-9-driver-eligibility-workflow.md)
- [Part 10 - Dispatch Integration](./10-part-10-dispatch-integration-workflow.md)
- [Part 13 - Ride Management](./13-part-13-ride-management-workflow.md)
- [Master backend workflow](./00-master-backend-workflow.md)
- [Part 14 backend documentation](../modules/Part-14/README.md)
- [Frontend implementation guide](../../frontend/09-rides-and-dispatch/14-part-14-matching-and-dispatch.md)
