# Part 13 - Workflows

## 1. Ride request validation and creation

```text
authenticated CUSTOMER
  -> user ACTIVE, not deleted, role CUSTOMER
  -> CustomerProfile exists
  -> coordinates and addresses valid
  -> pickup != destination (>= 50 m)
  -> passengerCount 1..8 and <= vehicle capacity
  -> vehicleType/vehicleCategory supported
  -> service area available (when enforced)
  -> payment method is CARD (default) or WALLET; CASH -> 422 RIDE_CASH_NOT_SUPPORTED
  -> quote resolved (cached estimate or fresh Part 16 estimate)
  -> promo validated and redeemed
  -> Ride(REQUESTED) + history(CREATE)
  -> RIDE_REQUESTED outbox event
  -> 201 (the ride waits in REQUESTED until it is paid)

payment secured
  -> Ride(SEARCHING) + history(START_SEARCH) + RIDE_SEARCH_STARTED
  -> dispatch discovery + offers + notifications
```

Scheduled rides (`scheduledPickupAt` at least 30 minutes ahead) are created `SCHEDULED`, queued and
dispatched by the existing scheduled-ride worker. They are documented as a pre-dispatch legacy
state; the canonical lifecycle starts when the worker activates the ride.

## 1.1 Prepaid-only

- A ride is **paid** while its payment is `AUTHORIZED` (not expired), `CAPTURED`, `SUCCEEDED` or
  `PARTIALLY_REFUNDED`.
- The customer pays a booked ride from its estimate, by card (`POST /payments`) or wallet
  (`POST /wallet/payments`).
- `payment.authorized` / `payment.captured` / `payment.succeeded` start the search. `ride-maintenance`
  does the same if an event was missed.
- An unpaid ride cannot be searched, assigned or started (`409 RIDE_PAYMENT_REQUIRED`).
- A ride still unpaid `RIDE_DISPATCH_EXPIRY_MINUTES` after `requestedAt` is `CANCELLED`
  (`PAYMENT_NOT_RECEIVED`), unless its payment is `INITIATED`, `PROCESSING` or `REQUIRES_ACTION`.
- A scheduled ride activates to `REQUESTED` and searches at once only if already paid. Recurring
  rides are created with `CARD` and are not charged automatically.

## 2. Idempotent creation

```text
request with key K, payload P
  -> resolve the active Customer and hash the payload
  -> record exists and not expired?          (checked BEFORE any quote is resolved)
       same payload hash -> return the existing ride + Idempotent-Replay: true
       different hash    -> 409 DUPLICATE_RIDE_REQUEST
  -> record expired -> continue
  -> validate locations/service area and resolve the quote
  -> advisory lock(customer, K) inside the transaction
  -> re-check the record, delete an expired one, create ride + record in one transaction
  -> concurrent request loses on the unique (customerId, K) index
       -> re-read the winner and replay it
```

The partial unique index on active customer rides is a second safeguard: even without a key, two
simultaneous requests cannot create two live rides.

## 3. Central lifecycle

Every status write goes through `transitionRide`:

1. Validate the action's target status.
2. Check the actor role for that action.
3. Protect terminal statuses; only an explicit Admin `CORRECT` with a recorded reason may reopen one.
4. Check the transition matrix (with the documented exceptional Admin cancel of `IN_PROGRESS`).
5. `UPDATE ... WHERE id=? AND status=? AND version=?`, incrementing `version`.
6. Insert `RideStatusHistory` in the same transaction.
7. Publish the outbox event in the same transaction.

A lost race returns `409 RIDE_OPERATION_CONFLICT`; it never writes a second history row.

## 4. Transition matrix

| From | Action | To | Actor |
|---|---|---|---|
| `REQUESTED` | Start search | `SEARCHING` | System/Admin |
| `REQUESTED` | Cancel | `CANCELLED` | Customer/Admin |
| `SEARCHING` | Assign Driver | `DRIVER_ASSIGNED` | Dispatch/Admin/Driver (offer) |
| `SEARCHING` | No Driver | `NO_DRIVER_FOUND` | System/Admin |
| `SEARCHING` | Expire | `EXPIRED` | System/Scheduler/Admin |
| `SEARCHING` | Cancel | `CANCELLED` | Customer/Admin |
| `DRIVER_ASSIGNED` | Driver approaching | `DRIVER_ARRIVING` | Driver |
| `DRIVER_ASSIGNED` | Direct arrival | `DRIVER_ARRIVED` | Driver |
| `DRIVER_ARRIVING` | Arrive | `DRIVER_ARRIVED` | Driver |
| `DRIVER_ARRIVING` / `DRIVER_ARRIVED` | Reassign | `DRIVER_ASSIGNED` | Admin/System |
| `DRIVER_ARRIVED` | Start | `IN_PROGRESS` | Driver |
| `IN_PROGRESS` | Complete | `COMPLETED` | Driver/System |
| `IN_PROGRESS` | Exceptional cancel | `CANCELLED` | Admin with approval reference |
| Terminal | Anything | rejected | - |

## 5. Terminal protection

`COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND` and `EXPIRED` cannot return to an active status through
the normal workflow. A completed ride cannot be cancelled. An explicitly authorized Admin correction
(`action: CORRECT`, `allowTerminalCorrection`) writes a new history row and preserves the previous
one.

## 6. Driver assignment validation

Before a final assignment (offer acceptance or Admin reassignment), the service re-checks from the
database:

- User is an active `DRIVER`; DriverProfile exists and is not deleted.
- Centralized `EligibilityService.assertEligible` returns eligible for this ride's vehicle type.
- Driver has an `ACTIVE` Driver-Operator association with an `APPROVED` Operator that has a licence
  number and an unexpired licence.
- Driver has an `ACTIVE` Driver-Vehicle assignment whose Vehicle belongs to that Operator.
- Vehicle is `APPROVED`, its type matches the ride, and its capacity covers `passengerCount`.
- Driver is online (accept/reassignment) and has no other live ride.
- For offer acceptance, Dispatch actually offered this ride to this Driver and the offer is `ACTIVE`.
- The ride does not already have a different live assignment. An offer acceptance is never a
  reassignment: it returns `409 RIDE_ALREADY_ASSIGNED` and has no side effect. Only an Admin
  `ADMIN_API` or internal `DISPATCH`/`SYSTEM` reassignment may replace the Driver.

The guarded ride update, the two active-assignment partial indexes and the active-ride indexes are the
final concurrency safeguards; Redis is never the authority.

## 7. Reassignment

```text
Authorised Admin reassign (or internal Dispatch/System reassignment)
  -> validate the new Driver
  -> close the live RideAssignment as REASSIGNED
  -> create a new ACTIVE RideAssignment with previousAssignmentId
  -> mark the new Driver's offer ACCEPTED and withdraw every other PENDING/SENT offer
  -> clear stale driverArrivingAt/arrivedAt and reconcile previous Driver availability
  -> update the Ride snapshot (driverProfileId, vehicleId, operatorId, assignedAt)
  -> history ASSIGN_DRIVER (previous status preserved)
  -> RIDE_DRIVER_REASSIGNED event
  -> AuditLog RIDE_REASSIGNED
  -> notify the Customer and the previous Driver
```

A duplicate assignment event for the same Driver returns the existing assignment without writing a
second history/event.

## 8. Arrival and start

- `arriving`: assigned Driver, `DRIVER_ASSIGNED`/`ACCEPTED` -> `DRIVER_ARRIVING`.
- `arrived`: assigned Driver, `DRIVER_ASSIGNED`/`ACCEPTED`/`DRIVER_ARRIVING` -> `DRIVER_ARRIVED`.
- Arrival location: submitted `lat`/`lng` if present, otherwise the Driver's last recorded location.
  The point must be finite/in range and within `RIDE_DRIVER_ARRIVAL_RADIUS_KM` (default 200 m) of the
  pickup. No verifiable location is `400 RIDE_ARRIVAL_LOCATION_REQUIRED`; outside the radius is
  `400 RIDE_DRIVER_NOT_AT_PICKUP`. Validation runs before any write.
- `start`: assigned Driver, status `DRIVER_ARRIVED` -> `IN_PROGRESS`.
- A repeated start returns `409 RIDE_ALREADY_STARTED`.
- A repeated arrival is idempotent.
- Location snapshots are stored in the history metadata; live tracking stays in Part 15.

## 9. Completion

```text
assigned Driver + IN_PROGRESS
  -> validate final distance/duration/tolls/waiting (finite, positive, hard caps, estimate deviation)
     -> outlier: 400 RIDE_FINAL_TELEMETRY_INVALID, no state/fare write
  -> final distance/duration (request or stored estimate/straight-line fallback for legacy)
  -> Part 16 final fare + breakdown
  -> COMPLETED + completedAt + finalFare + finalFareBreakdown + ratingEligible
  -> close the active RideAssignment
  -> promo usage, Driver/Customer ride counts, availability resume
  -> referrals qualification
  -> RIDE_COMPLETED event (paymentStatus PENDING, earningsTrigger true)
  -> receipt + notifications + socket
```

Downstream payment/earnings failures do not roll back `COMPLETED`. Repeating the call returns the
same ride and does not duplicate history, the event, a payment or earnings.

## 10. Cancellation

| Actor | Allowed stages | Notes |
|---|---|---|
| Customer | `SCHEDULED`, `REQUESTED`, `SEARCHING`, `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` | `IN_PROGRESS` only if the business flag is on. |
| Driver | `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` | Not an active trip. |
| Admin/Super Admin | every non-terminal stage | `IN_PROGRESS` requires `exceptional` + an approval reference; audited. |

Processing: check the reason and the Part 21 policy (202 when it needs an administrator) -> validate
permission and stage -> transition `CANCELLED` with actor/reason/note/fee reference -> Part 21 record
and fee in the same transaction -> close the assignment -> release the promo -> Part 14 cancellation
sync withdraws every `PENDING`/`SENT` offer and matching attempt and cancels active DispatchSessions -> resume the Driver
if still eligible -> `RIDE_CANCELLED` event with `refundRequested`, `stoppedDispatch`,
`withdrawnOfferCount` and `withdrawnOfferDriverProfileIds`. For an Admin cancellation the `AuditLog`
row is inserted in the **same transaction**, so an audit failure rolls the cancellation back. After
commit the other parties and offered Drivers are notified. Double cancellation returns the existing
cancelled ride without overwriting the first reason or writing a second history row. Customer/Driver
responses omit `cancelledById` and `cancellationNote`; those are Admin-only.

## 11. Cancellation/refund boundary

Ride Management owns orchestration, authorization, status, reason/actor history and the dispatch
stop event. Cancellation & Refund / Payment own fee calculation, refund eligibility, reversal and
financial adjustment records. Only `cancellationFeeReference` is stored on the ride. See
[Part 21](../Part-21/05-WORKFLOWS.md).

## 11.0 Automatic refunds

A paid ride that ends `CANCELLED`, `NO_DRIVER_FOUND` or `EXPIRED` is returned by Part 21
(`EndedRideSettlementService`), without the cancellation fee if a policy set one:

| Payment | Action |
|---|---|
| Card collected | Provider refund |
| Card authorized or unfinished | Voided |
| Wallet | Wallet credit; payment becomes `REFUNDED` |
| Split | Wallet part credited or released, card part refunded or voided |

- Triggered by `ride.cancelled`, `ride.no_driver_found`, `ride.expired`, by a payment confirmed after
  the ride ended, and by the `cancellation-refund-maintenance` job (rides updated in the last 7 days).
- Repeated calls refund once; money already credited to the wallet is not returned to the card again.
- No maker-checker: the policy decides. Admin-initiated refunds still need two administrators.
- Left to an administrator: a ride whose trip had started, one cancelled with a fee reference that an
  administrator sent, and a refund that keeps failing at the provider.

## 11.1 Maintenance sweep and Part 14 ownership

The minute-level `ride-maintenance` worker delegates stale `SEARCHING` finalization to Part 14's
`finalizeStaleDispatchSearches` (the single exhaustion authority):

- reads `SEARCHING` rides whose `searchStartedAt` (or `requestedAt`) is older than the Part 14 max
  dispatch duration (configured by `DISPATCH_MAX_DURATION_SECONDS`, defaulting to
  `RIDE_DISPATCH_EXPIRY_MINUTES * 60`);
- lets Part 14 decide `NO_DRIVER_FOUND` (no offers) vs `EXPIRED` (offers existed) and invoke Part 13's
  authorized `markNoDriverFound` / `markExpired`;
- writes `RideStatusHistory`, the `RIDE_NO_DRIVER_FOUND` / `RIDE_EXPIRED` outbox event and the
  customer notification;
- Part 14's `dispatch-maintenance` worker separately handles offer expiry, pending offer delivery
  recovery, stuck-session recovery, unstarted dispatch recovery, eligibility-change reconciliation,
  stale presence cleanup and dispatch outbox retry;
- `ride-maintenance` requeues cooled-down `FAILED` ride outbox events after the retry limit and
  retries retryable `PENDING`/`FAILED` rows with exponential backoff and claim leases. A missing
  transport never marks an event `PUBLISHED`.

The sweep is safe on several instances: every transition is guarded by status + version, so a
concurrent accept/cancel simply makes one worker skip the ride.

## 11.2 Scheduled and safety states

- Scheduled activation (`SCHEDULED → REQUESTED`, then `SEARCHING` once paid) hands off to durable Part 14 dispatch;
  expiry (`SCHEDULED → CANCELLED`) goes through `RideLifecycleService` with `source: SCHEDULER`,
  writing `ACTIVATE` / `START_SEARCH` / `CANCEL` history and a
  cancellation outbox event.
- Recurring ride creation records the initial `CREATE` history row.
- SOS escalation (`→ EMERGENCY`) goes through the lifecycle service and writes
  `ESCALATE_EMERGENCY` history; the SOS alert itself remains owned by the safety module.

## 12. Reliability

- Creation and lifecycle writes are transactional.
- Events use the transactional outbox; unique keys make publication idempotent.
- Publishing is best-effort after commit; failed rows stay retryable and observable.
- Optimistic concurrency (`version`) protects every transition.
- Database partial unique indexes protect active rides and assignments.
- External route/pricing failures return `503 RIDE_SERVICE_UNAVAILABLE`; completion downstream
  failures never undo a completed ride.

## 13. Observability

`logRide` emits one JSON line per operation with ride id/reference, correlation id, actor, previous
and new status, event id and error code. Personal data, exact coordinates and payment credentials are
never logged. `RideMetrics` counts created/searching/assigned/started/completed/cancelled/no-driver/
expired/conflicts/assignment failures/downstream failures; the Admin metrics endpoint adds current
searching/active counts.
