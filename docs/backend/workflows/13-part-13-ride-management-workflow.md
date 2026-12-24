# Part 13 - Ride Management Workflow

> **Source of truth:** verified against `src/modules/ride/`, `prisma/schema/rides.prisma`,
> `prisma/schema/audit.prisma`, `src/sockets/socket.handlers.ts` and
> `prisma/migrations/20261212100000_part13_ride_management/` on `part-13-by-mesbah`.

Ride Management owns the ride lifecycle. It coordinates Dispatch (Part 14), Location (Part 15),
Pricing (Part 16), Payment (Part 17), Wallet (Part 18), Notifications (Part 11) and the later
Cancellation/Refund, Earnings and Operator Settlement modules without duplicating them.

Detailed backend docs: [Part 13 README](../modules/Part-13/README.md).

---

## 1. Actors

| Actor | What Part 13 lets them do |
|---|---|
| Customer | Create, read, track and cancel their own rides. |
| Driver | See assigned rides; arrive, start, complete and cancel at permitted stages. |
| TVDE Operator | Monitor rides belonging to their Operator; PII-masked. |
| Fleet Manager | Monitor the same rides when the Operator granted `DRIVER_VIEW`. |
| Admin | Search, read, cancel (including the exceptional IN_PROGRESS workflow) and reassign. |
| Super Admin | Everything an Admin can do. |
| System / Dispatch / Scheduler | Start search, assign, mark no-driver-found/expired, close assignments. |

---

## 2. Canonical lifecycle

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> SEARCHING: payment secured
    SEARCHING --> DRIVER_ASSIGNED: assignment
    SEARCHING --> NO_DRIVER_FOUND
    SEARCHING --> EXPIRED
    DRIVER_ASSIGNED --> DRIVER_ARRIVING
    DRIVER_ASSIGNED --> DRIVER_ARRIVED: direct arrival
    DRIVER_ARRIVING --> DRIVER_ARRIVED
    DRIVER_ARRIVED --> IN_PROGRESS: start
    IN_PROGRESS --> COMPLETED: complete
    REQUESTED --> CANCELLED
    SEARCHING --> CANCELLED
    DRIVER_ASSIGNED --> CANCELLED
    DRIVER_ARRIVING --> CANCELLED
    DRIVER_ARRIVED --> CANCELLED
    IN_PROGRESS --> CANCELLED: Admin exceptional only
```

`COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND` and `EXPIRED` are terminal. `SCHEDULED` is a
pre-dispatch state for recurring rides; `ACCEPTED` is the legacy alias for `DRIVER_ASSIGNED`;
`EMERGENCY` is the SOS overlay.

Every transition is written by `RideLifecycleService.transitionRide` with:
status + version guarded update, one `RideStatusHistory` row, one outbox event, role authorization,
terminal protection and `RIDE_OPERATION_CONFLICT` on a lost race.

---

## 3. Creation workflow

```mermaid
sequenceDiagram
    participant C as Customer App
    participant API as Ride API
    participant P as Pricing / Routing
    participant DB as PostgreSQL
    participant D as Dispatch
    C->>API: POST /rides (+ Idempotency-Key)
    API->>API: auth, account, profile, coordinates, capacity, area, payment
    API->>P: quote (cached or fresh)
    P-->>API: estimate + zones + promo
    API->>DB: transaction (advisory lock, Ride, history, idempotency, outbox)
    DB-->>API: REQUESTED
    API-->>C: 201 ride (awaiting payment)
    C->>API: pay (POST /payments or /wallet/payments)
    API->>DB: payment secured: REQUESTED -> SEARCHING
    API->>D: durable Part 14 dispatch start (session + offers)
```

Key rules:

- `customerId` comes only from the token.
- Pickup/destination must differ by at least 50 m.
- Passenger count <= the category capacity.
- Service area and payment readiness are configurable.
- Prepaid-only: `CASH` is `422 RIDE_CASH_NOT_SUPPORTED` (default `CARD`). An unpaid ride stays
  `REQUESTED`, cannot be assigned or started (`409 RIDE_PAYMENT_REQUIRED`), and is cancelled after
  `RIDE_DISPATCH_EXPIRY_MINUTES` unless its payment is still in progress.
- Replay is checked before quote resolution, so it works after the Redis estimate cache expires.
- Same key + same payload replays; same key + another payload is `409 DUPLICATE_RIDE_REQUEST`.
- A customer has at most one live ride (DB partial unique index).
- The initial history is `CREATE`; `START_SEARCH` follows the payment.

---

## 4. Assignment / reassignment workflow

```mermaid
sequenceDiagram
    participant D as Dispatch
    participant A as Assignment Service
    participant E as Eligibility
    participant DB as PostgreSQL
    D->>A: assign ride + Driver
    A->>A: profile exists / active Driver
    A->>E: assertEligible(vehicle type)
    E-->>A: eligible or structured reasons
    A->>A: Operator, licence, vehicle, capacity, online, no other ride
    A->>A: reject if another Driver is live assigned (offer accept never reassigns)
    A->>DB: transaction
    DB->>DB: close previous assignment (REASSIGNED) only for authorised reassignment
    DB->>DB: create ACTIVE assignment (previousAssignmentId)
    DB->>DB: winner offer ACCEPTED, other ACTIVE offers WITHDRAWN
    DB->>DB: guarded Ride update + history + event
    A-->>D: DRIVER_ASSIGNED or 409 RIDE_ALREADY_ASSIGNED
```

- Centralized eligibility is authoritative; Redis is only a hint.
- The two active-assignment partial indexes and the active-ride indexes are the final safeguards.
- Offer acceptance cannot replace another Driver's active assignment; only Admin `ADMIN_API` or
  internal Dispatch/System reassignment can.
- A duplicate assignment event for the same Driver is a no-op.
- Reassignment preserves every previous assignment and status row.
- No eligible Driver: `NO_DRIVER_FOUND`; timeout: `EXPIRED`.

---

## 5. Arrival, start and completion

```text
Driver assigned
  -> POST /driver/rides/:id/arriving  -> DRIVER_ARRIVING
  -> POST /driver/rides/:id/arrived   -> DRIVER_ARRIVED
  -> POST /driver/rides/:id/start     -> IN_PROGRESS
  -> POST /driver/rides/:id/complete  -> COMPLETED
```

- Only the assigned Driver can perform these actions.
- Arrival is checked against the pickup within `RIDE_DRIVER_ARRIVAL_RADIUS_KM` (default 200 m), using
  the submitted point or the Driver's last recorded location; missing/invalid/too-far is rejected
  before any write.
- A duplicate start is `409 RIDE_ALREADY_STARTED`; duplicate arrival is a no-op.
- Completion first bounds distance/duration/tolls/waiting and rejects unreasonable deviation from
  the estimate (`RIDE_FINAL_TELEMETRY_INVALID`), then requests the final fare from Part 16, snapshots the breakdown, marks
  `ratingEligible`, closes the assignment, updates ride counts, resumes availability and qualifies
  referrals.
- Completion is idempotent: no duplicate history, event, payment or earnings.
- Payment is decoupled: `RIDE_COMPLETED` carries `paymentStatus: PENDING`; a payment failure never
  reverses `COMPLETED`.

---

## 6. Cancellation workflow

```mermaid
flowchart TD
    A[Actor requests cancellation] --> B{Role and stage allowed?}
    B -- no --> C[403 RIDE_CANCELLATION_NOT_ALLOWED]
    B -- yes --> D{Already CANCELLED?}
    D -- yes --> E[Return existing ride, no new history]
    D -- no --> F[Guarded CANCEL + history]
    F --> G[Close assignment]
    G --> H[Release promo]
    H --> H2[Withdraw all ACTIVE offers]
    H2 --> I[Resume Driver if still eligible]
    I --> J[RIDE_CANCELLED outbox: refundRequested, stoppedDispatch, withdrawn offers]
    J --> J2{Admin?}
    J2 -- yes --> J3[AuditLog RIDE_CANCELLED in the same transaction]
    J2 -- no --> J4[No platform audit row]
    J3 --> K[Notify other parties + offered Drivers]
    J4 --> K
```

| Actor | Stages |
|---|---|
| Customer | `SCHEDULED`, `REQUESTED`, `SEARCHING`, `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` (+ `IN_PROGRESS` only with the business flag) |
| Driver | `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` |
| Admin | Every non-terminal; `IN_PROGRESS` needs `exceptional` + approval reference |

Cancellation reasons, policies, fees and refunds belong to
[Part 21](21-part-21-cancellation-and-refund-management-workflow.md); Part 13 stores only the fee
reference.

**Automatic refund.** A paid ride that ends `CANCELLED`, `NO_DRIVER_FOUND` or `EXPIRED` is returned,
without the cancellation fee if a policy set one: collected card refunded, authorized card voided, wallet money credited back, split payments
handled part by part. A 7-day maintenance sweep retries. No maker-checker applies. Rides whose trip
had started, or cancelled with an administrator's own fee reference, are left to an administrator. Details:
[Part 13 workflows §11.0](../modules/Part-13/04-WORKFLOWS.md).

---

## 7. Authorization and privacy

- Customer/driver reads are scoped by the authenticated profile; another user's ride is a 404.
- Operator reads use the ride's Operator snapshot, with a legacy association fallback.
- Fleet Managers need an ACTIVE membership and `DRIVER_VIEW`.
- Operator/Fleet responses mask customer contact data and round coordinates to three decimals.
- Customer/Driver/Operator/Fleet projections omit `cancelledById` and `cancellationNote`; Admin rides
  retain them. The Customer/Driver cancellation response is re-read through the role projection.
- Admin writes are audited with actor, role, before/after, IP and user agent; the Admin cancellation
  audit is in the same transaction as the status change.
- Socket `join_ride` applies the same rules before joining `ride_<id>`.

---

## 8. Events and integrations

| Event | Consumed by |
|---|---|
| `RIDE_REQUESTED` | Dispatch/analytics |
| `RIDE_SEARCH_STARTED` | Dispatch |
| `RIDE_DRIVER_ASSIGNED` / `RIDE_DRIVER_REASSIGNED` | Notifications, Operator monitoring |
| `RIDE_DRIVER_ARRIVING` / `RIDE_DRIVER_ARRIVED` | Notifications, Part 15 |
| `RIDE_STARTED` | Part 15, notifications |
| `RIDE_COMPLETED` | Part 17 Payments, Earnings, Rating, notifications |
| `RIDE_CANCELLED` | Cancellation & Refund, Dispatch, notifications |
| `RIDE_NO_DRIVER_FOUND` / `RIDE_EXPIRED` | Dispatch, notifications |

Events are written to `ride_event_outbox` with a unique idempotency key. A row is `PUBLISHED` only
after a configured transport succeeds; no transport leaves it `PENDING`, failures use exponential
backoff, and exhausted `FAILED` rows are requeued after a cooldown.

---

## 8.1 Background maintenance

- `ride-maintenance` runs every minute for Part 13 outbox maintenance and compatibility.
- Stale-search exhaustion (`SEARCHING` beyond `RIDE_DISPATCH_EXPIRY_MINUTES`) is delegated to the
  Part 14 dispatch exhaustion authority (`finalizeStaleDispatchSearches`): Part 14 decides
  `NO_DRIVER_FOUND` (no offers) vs `EXPIRED` (offers existed) and calls Part 13's authorized
  `markNoDriverFound` / `markExpired`, which write history, outbox and customer notification through
  centralized services. There is no competing terminal decision.
- The same job searches paid rides still in `REQUESTED`, cancels unpaid ones. Part 21's job retries refunds.
- Cooled-down `FAILED` outbox events are requeued, then retryable `PENDING`/`FAILED` events are
  retried automatically with multi-worker claim leases.
- Scheduled activation commits `SCHEDULED -> REQUESTED`, then `SEARCHING` once paid, and hands off to
  durable Part 14 dispatch start; scheduled expiry and SOS escalation go through the lifecycle service and write
  `ACTIVATE` / `START_SEARCH` / `CANCEL` / `ESCALATE_EMERGENCY` history rows.
- Part 14 maintenance (`dispatch-maintenance`) owns offer expiry, durable dispatch-start recovery,
  stuck-session recovery, eligibility-change reconciliation and dispatch outbox retry.

## 9. Observability

- One JSON log line per operation with ride id/reference, correlation id, actor, statuses, event id
  and error code.
- Metrics: created, searching, assigned, started, completed, cancelled, no-driver, expired,
  transition conflicts, assignment failures, downstream failures; current searching/active counts.
- No personal data, exact coordinates or payment credentials in logs.

---

## 10. Related workflow files

- [Part 9 - Driver Eligibility](./09-part-9-driver-eligibility-workflow.md)
- [Part 10 - Dispatch Integration](./10-part-10-dispatch-integration-workflow.md)
- [Part 11 - Notifications & Expiry monitoring](./11-part-11-notifications-and-expiry-monitoring-workflow.md)
- [Master backend workflow](./00-master-backend-workflow.md)
- [Part 13 backend documentation](../modules/Part-13/README.md)
- [Part 14 - Ride Matching & Dispatch](./14-part-14-ride-matching-dispatch-workflow.md)
- [Frontend implementation guide](../../frontend/09-rides-and-dispatch/README.md)
