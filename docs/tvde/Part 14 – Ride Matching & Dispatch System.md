# Part 14 – Ride Matching & Dispatch System

## Backend Functional & Technical Specification (Aligned with Part 13)

**Platform:** Portugal TVDE Ride-Sharing Platform  
**Priority:** P0  
**Status:** Proposed implementation specification; reconcile against repository before coding.

> **Implementation note (2026-12-23).** The platform is prepaid-only: Part 14 dispatches a ride only once
> its payment is authorized or captured.

## 1\. Objective

Part 14 owns driver discovery, matching, dispatch sessions, offers, reservations, retries, and recovery. It finds an eligible available Driver for a Ride created by Part 13.

Part 14 must **not** duplicate Part 13 Ride lifecycle, final assignment authority, cancellation rules, PricingService, or centralized EligibilityService.

## 2\. Ownership and Integration Boundaries

| Concern | Authoritative owner | Part 14 responsibility |
| --- | --- | --- |
| Ride creation, status, history | Part 13 | Consume committed `SEARCHING` rides; request transitions |
| Driver eligibility | Existing EligibilityService | Validate before offer and again before assignment |
| Driver/Operator/Vehicle records | Existing domain services | Read via established services |
| Nearby Driver discovery | Part 14 | Redis GEO and freshness filtering |
| Matching/ranking | Part 14 | Filter and rank candidates |
| Offer lifecycle | Part 14 | Create, send, accept, reject, expire, withdraw |
| Driver reservation | Part 14 | Temporary reservation and cleanup |
| Final Ride assignment | Part 13 | Invoke protected atomic assignment operation |
| Reassignment authorization | Part 13 | Orchestrate search after authorized release |
| Ride cancellation | Part 13 | Stop dispatch, withdraw offers, release reservations |
| Trip location | Existing integration / future Part 15 | Use fresh available data; do not invent verified GPS |
| Fare/payment/refund | PricingService / later Parts | No duplicate financial logic |

### Existing Part 13 code to inspect and reuse

The independent audit identified `Ride`, `RideStatusHistory`, `RideAssignment`, `RideOffer`, `RideEventOutbox`, ride idempotency records, `createRide`, `assignDriver`, existing accept/reassign routes, and a maintenance sweep. **Do not create a second independent Ride assignment engine, duplicate** `RideOffer` **table, or conflicting sweep.**

## 3\. Mandatory Part 13 Integration Fixes

**P0 — Driver takeover:** A Driver holding an old offer must never take over a Ride already assigned to another Driver. The audit reproduced this in `DRIVER_ARRIVING` and `DRIVER_ARRIVED`. Driver offer acceptance must reject an existing active assignment; only authorized Admin/Dispatch reassignment can replace it.

**P1 — Outbox:** Never mark events `PUBLISHED` without successful delivery. Recoverable `FAILED` events must support retry/requeue after recovery.

**Shared boundary:** Cancellation must withdraw outstanding offers. Dispatch initiation after Ride commit must be durable/recoverable. Previous Driver availability and arrival timestamps must be reconciled during reassignment. Only one authoritative process should decide Ride `NO_DRIVER_FOUND`/`EXPIRED`.

**Additional Part 13 release blocker:** Untrusted completion distance/duration must be validated by Part 13; this is not a reason to duplicate PricingService in Part 14.

Part 14 development can begin independently, but end-to-end completion requires these integration defects to be resolved.

## 4\. Roles and Permissions

- **CUSTOMER:** Requests/cancels Ride through Part 13 and receives assignment updates; cannot control matching.
- **DRIVER:** Manages own availability; views and responds only to own offers.
- **TVDE_OPERATOR:** Views dispatch activity within authorized Operator scope.
- **FLEET_MANAGER:** Views only permitted Operator records with active membership and appropriate permission.
- **ADMIN:** Monitors, investigates and performs authorized retry/reassignment.
- **SUPER_ADMIN:** Manages global dispatch settings and audits privileged changes.

Use existing authentication, ownership, RBAC and Socket.IO room authorization patterns.

## 5\. Dispatch Lifecycle

1. Part 13 commits Ride in `SEARCHING`.
2. Durable dispatch-start event/job is recorded or consumed.
3. Part 14 creates/resumes a unique Dispatch Session.
4. Discover nearby online Drivers using Redis GEO.
5. Exclude stale, unavailable, busy, reserved and incompatible candidates.
6. Validate candidates through authoritative EligibilityService.
7. Rank by pickup distance; optionally use trustworthy ETA.
8. Send time-limited offers sequentially or to a small approved batch.
9. Driver accepts, rejects or times out.
10. On acceptance, validate offer ownership, expiry, Ride state, current assignment and eligibility again.
11. Call Part 13's atomic assignment service.
12. On success, close competing offers, release reservations, persist outcome and notify Customer/Driver.
13. On rejection/timeout, continue within configured limits.
14. If exhausted, request Part 13's authorized `NO_DRIVER_FOUND` or `EXPIRED` outcome.

### Separate state machines

Ride status remains exclusively in Part 13. Suggested Dispatch Session states: `PENDING`, `SEARCHING`, `OFFER_SENT`, `WAITING_FOR_RESPONSE`, `ASSIGNED`, `REASSIGNING`, `NO_DRIVER_FOUND`, `CANCELLED`, `FAILED`.

Offer/Attempt states: `PENDING`, `SENT`, `ACCEPTED`, `REJECTED`, `TIMED_OUT`, `WITHDRAWN`, `FAILED`. Avoid redundant session and offer states.

### Invariants

- Exactly one authoritative active Ride assignment.
- A normal Driver accept never replaces an existing active assignment.
- Terminal/cancelled Ride cannot receive a new assignment.
- Redis reservation is not final assignment authority.
- Every job, event consumer and response handler is idempotent.

## 6\. Driver Availability and Redis

Suggested keys (reuse existing conventions rather than duplicate):

- `drivers:online:geo`
- `driver:availability:{driverId}`
- `driver:location:{driverId}`
- `driver:active-ride:{driverId}`
- `dispatch:ride:{rideId}`
- `dispatch:offer:{offerId}`
- `dispatch:driver-offer:{driverId}`
- `dispatch:lock:{rideId}`

Driver availability requires online status, fresh location, no incompatible active Ride/offer, and authoritative eligibility. Redis is a discovery/performance layer; Driver, Operator, Vehicle, document, association and assignment records remain authoritative in the database.

Use configurable TTL and location freshness. Clean stale presence, expired offers and reservations. Redis outage/restart must fail safely or use an explicitly approved fallback; never assume stale cached data is valid.

## 7\. Discovery, Filtering and Ranking

**Discovery:** Query Redis GEO around pickup within configurable initial radius. Expand by approved steps up to maximum radius/rounds.

**Mandatory filters:** Online, location fresh, availability, no conflicting active Ride/offer, Driver account gate open (`DriverAccountReader.accountGateOpen`, Part 4 §4A.9; ADR-009), eligible Driver, approved active Operator, active association, valid assigned Vehicle/documents, category, capacity, service area.

**Ranking:** Pickup distance first. Reliable ETA may be a secondary factor. Do not implement complex weighted fairness or acceptance-history scoring without approval. Use deterministic tie-breaking and bounded candidate batches.

**Eligibility:** Check before sending an offer **and again immediately before final assignment**, using the existing EligibilityService. An eligibility change must prevent new offers and unsafe pending acceptance, but must not automatically cancel an ongoing Ride.

## 8\. Ride Offer Lifecycle

Each offer records Ride, Driver, session/attempt, status, created/sent/expiry/response timestamps, and optional rejection reason. Reuse existing `RideOffer` when possible.

**Delivery:** Authenticate Driver Socket.IO room; persist offer before sending; distinguish persisted, delivery attempted and delivered/acknowledged. Optional push fallback requires a defined contract.

**Accept:** Verify own offer, unexpired/unwithdrawn status, Ride still eligible for assignment, no active assignment, availability and authoritative eligibility. Call Part 13 atomic assignment. Losing or late accepts must never modify Ride.

**Reject:** Persist rejection, release reservation and continue dispatch.

**Timeout:** Mark timed out idempotently, release reservation and continue.

**Reservation:** Prevent incompatible simultaneous offers using TTL and recovery-safe release. Redis locks alone are insufficient for assignment safety.

## 9\. Assignment and Reassignment

Part 13's assignment operation must own transaction, version guard, unique constraints, status/history and eligibility revalidation. Part 14 orchestrates offer acceptance, not direct Ride table updates.

Authorized reassignment before pickup may occur for Driver cancellation, no-show, unavailability or Admin intervention:

1. Verify permission and Ride state through Part 13.
2. Record actor and reason.
3. Release/reassign the previous assignment through Part 13.
4. Clear stale arrival state and reconcile previous Driver availability.
5. Start new dispatch round; exclude previous Driver when appropriate.
6. Notify Customer and affected Drivers.

Never automatically reassign an `IN_PROGRESS` Ride.

**Suspension (ADR-005).** When the assigned Driver, Vehicle or Operator is suspended or becomes ineligible, a Ride in `DRIVER_ASSIGNED`, `DRIVER_ARRIVING` or `DRIVER_ARRIVED` is released through Part 13's authorized reassignment and a new dispatch round starts, as in the steps above. A Ride in `IN_PROGRESS` is left untouched and finishes normally (Part 13 §6.5). `DRIVER_ARRIVING`/`DRIVER_ARRIVED` back-transitions require explicit authorized reassignment, not normal Driver acceptance.

## 10\. Cancellation and Terminal-State Synchronization

When Part 13 cancels a Ride, Part 14 must:

- Stop new offers and mark session cancelled.
- Withdraw all outstanding persistent offers.
- Release reservations.
- Notify offered Drivers through the approved event contract.
- Reject any late acceptance.
- Handle repeated cancellation events safely.

For `NO_DRIVER_FOUND`/`EXPIRED`, stop dispatch and release state. Reconcile Part 13's existing maintenance sweep so there are no competing terminal transitions.

## 11\. Persistence

Proposed logical models, **subject to repository reconciliation**:

- **DispatchSession:** `id`, `rideId`, `status`, `searchRound`, `currentRadius`, `startedAt`, `completedAt`, `failureReason`, timestamps.
- **DispatchAttempt:** `id`, `dispatchSessionId`, `rideId`, `driverId`, `offerId`, `status`, `sentAt`, `respondedAt`, `expiresAt`, `rejectionReason`, metadata.
- **DriverReservation:** Persistent table only if existing offer/assignment records plus Redis cannot provide required recovery.
- **DispatchHistory:** Durable state changes, possibly using existing event/attempt history if equivalent.

Do not duplicate RideAssignment, RideStatusHistory or existing RideOffer. Use Prisma/PostgreSQL conventions and safe migrations. Add uniqueness/indexes for active sessions/offers/reservations as needed.

## 12\. Proposed APIs

Reconcile all proposed endpoints with existing routes before implementation.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/driver/dispatch/offers` | Own active offers |
| POST | `/driver/dispatch/offers/:offerId/accept` | Accept own offer |
| POST | `/driver/dispatch/offers/:offerId/reject` | Reject own offer |
| GET | `/driver/dispatch/status` | Own availability |
| PATCH | `/driver/dispatch/availability` | Update availability |
| GET | `/admin/dispatch/sessions` | List sessions |
| GET | `/admin/dispatch/sessions/:sessionId` | Session details |
| GET | `/admin/dispatch/rides/:rideId/attempts` | Attempt history |
| POST | `/admin/dispatch/rides/:rideId/retry` | Authorized retry |
| POST | `/admin/dispatch/rides/:rideId/cancel` | Stop dispatch only; not necessarily cancel Ride |

**Compatibility:** Part 13 already has `PATCH /rides/:id/accept`. Do not leave two independent acceptance implementations. Keep as a secure adapter or deprecate through an explicit migration plan. Existing `POST /admin/rides/:rideId/reassign` must remain an authoritative authorization boundary or be explicitly refactored.

## 13\. Background Jobs and Events

**Jobs:** Dispatch-start recovery, offer expiration, availability cleanup, stuck-session recovery, eligibility-change reconciliation. All jobs must be idempotent and multi-worker safe.

**Published events (ADR-004).** Names follow the Platform Event Catalogue: `dispatch.started`, `dispatch.offer.created`, `dispatch.offer.sent`, `dispatch.offer.accepted`, `dispatch.offer.rejected`, `dispatch.offer.expired`, `dispatch.offer.withdrawn`, `dispatch.assigned`, `dispatch.failed`, `dispatch.restarted`, `driver.availability.changed`.

**Consumed events.** `ride.search.started` (starts or resumes the session), `ride.cancelled`, `ride.no_driver_found`, `ride.expired`, `ride.driver.assigned`, `ride.driver.reassigned` (all from Part 13), and `driver.eligibility.changed` (from Part 9) and `driver.account.status.changed` (from Part 4). Part 14 publishes none of these. Previous names `driver.offer.*` and `driver.assigned` are replaced by the names above. Part 13 remains the only publisher of terminal Ride status events.

Use event ID, version, timestamp, correlation ID, Ride/Driver/Offer/Session IDs and minimal necessary metadata. Do not expose unnecessary PII. Transactional outbox must reflect actual transport delivery, and consumers must handle duplicate events.

## 14\. Failure and Recovery

| Scenario | Required behavior |
| --- | --- |
| No eligible Driver | Expand search, bounded retries, then Part 13 no-driver outcome |
| Reject/timeout | Persist result, release reservation, continue |
| Expired/late accept | Reject without changing Ride |
| Two Drivers accept | Exactly one succeeds |
| Driver becomes ineligible | Block offer/assignment and continue |
| Redis unavailable | Safe failure/degraded mode; no unsafe assignment |
| Socket delivery fails | Durable offer remains recoverable/expirable |
| Worker crashes | Resume from persistent state without duplicate offers |
| Ride cancelled | Withdraw offers, stop dispatch, release reservations |
| Assignment conflict | Never overwrite assigned Driver |
| Outbox transport fails | Keep retryable state; never falsely publish |

## 15\. Security and Observability

Enforce own-offer ownership, expiration, cancellation, Operator scoping, active Fleet membership, Admin permissions, authenticated Socket.IO rooms and minimal offer PII. Audit privileged retries and reassignment. Propagate correlation IDs across Ride and Dispatch.

Monitor dispatch count, successful assignment rate, average assignment time, no-driver count, acceptance/rejection/timeout rates, retry/reassignment, stale location exclusions, worker errors, outbox backlog and reservation cleanup.

## 16\. Required Tests

- Nearby GEO discovery, radius expansion, stale/offline filtering.
- Eligibility, Operator, association, Vehicle, category and capacity filters.
- Offer delivery, own-offer authorization, reject, timeout, expiry and duplicate response.
- Two simultaneous accepts: exactly one assignment.
- Second Driver cannot take over Ride in `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`.
- Driver becomes ineligible between offer and accept.
- Authorized reassignment works; `IN_PROGRESS` is protected.
- Cancellation withdraws offers; cancel/accept race is safe.
- Worker crash after Ride commit but before dispatch start recovers.
- Redis failure/restart, Socket delivery failure, outbox retry and duplicate event delivery.
- Cross-Operator/Fleet access and unauthorized Socket.IO room join are denied.

Run against isolated local throwaway PostgreSQL and Redis; mock external providers. Never use hosted/production services for destructive tests.

## 17\. Business Decisions Still Required

1. Initial/maximum radius and expansion policy.
2. Offer timeout, maximum dispatch duration and round count.
3. Sequential vs small-batch parallel dispatch (initial recommendation: sequential or small batch).
4. Maximum simultaneous offers per Driver.
5. Location freshness threshold and reservation TTL.
6. Distance vs ETA ranking.
7. Allowed automatic reassignment cases.
8. Redis/Socket outage fallback.
9. Offer data disclosure and push fallback.
10. Whether persistent reservations are necessary.

Do not hardcode unapproved values.

## 18\. Implementation Phases

**14A — Audit and contracts:** Inspect existing Part 13 dispatch/offer/assignment code; reconcile routes/models; confirm ownership and resolve takeover/outbox prerequisites.

**14B — Discovery:** Availability, Redis GEO, freshness, eligibility, filtering, ranking.

**14C — Offers:** Durable offer lifecycle, Socket delivery, accept/reject/timeout, reservation, Driver APIs.

**14D — Assignment:** Atomic Part 13 integration, competing offer withdrawal, authorized reassignment, cancellation coordination.

**14E — Reliability:** Durable start, idempotent workers, retry, crash recovery, Redis reconciliation.

**14F — Hardening:** Admin APIs, metrics, audit, RBAC, concurrency/security tests and documentation.

## 19\. Definition of Done

- [ ] No duplicate assignment authority or conflicting offer tables.
- [ ] Driver takeover defect closed.
- [ ] Outbox delivery and retry verified.
- [ ] Fresh eligible Driver discovery and ranking works.
- [ ] Offer accept/reject/timeout and reservations work.
- [ ] Only one Driver can win an assignment.
- [ ] Cancellation withdraws offers and prevents late accept.
- [ ] Reassignment is authorized and history-preserving.
- [ ] Worker crash, Redis outage and failed delivery are recoverable.
- [ ] Role/Operator/Fleet/Socket.IO authorization verified.
- [ ] Migrations, type-check, lint/build and relevant tests pass.
- [ ] Configuration decisions documented.

**Part 14 is complete only after end-to-end verification against the real Part 13 integration boundaries.**

---

## 20\. ADR Alignment (Phase 4)

| Decision | Change in this document |
| --- | --- |
| ADR-002 | `driverId` in Redis keys, offers and events is `Driver.id`. A Driver with a null `userId` is never a dispatch candidate |
| ADR-004 | Event names in §13 follow the Platform Event Catalogue |
| ADR-005 | Suspension handling added to §9 |
| ADR-009 | The account filter in §7 reads `DriverAccountReader.accountGateOpen` |
