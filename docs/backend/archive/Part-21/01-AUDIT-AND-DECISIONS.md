# 01 - Audit & Decisions

The audit below was made read-only, before any code was written.

## Audit report (spec §29.1)

### Already implemented and reused

| What | Where |
|---|---|
| Ride lifecycle, cancellation routes, exceptional termination (Part 13, ADR-015) | `src/modules/ride/` |
| Offer withdrawal and driver release (Part 14) | `src/modules/dispatch/` |
| Arrival check against the tracked position (Part 15) | `src/modules/location/location.geofence.service.ts` |
| Fare quote and final fare (Part 16) | `Ride.estimatedFare`, `RideFare` |
| Gateway refund, void, capture, webhooks, reconciliation (Part 17) | `PaymentRefundService`, `PaymentService` |
| Wallet credit and split reservation (Part 18) | `WalletRefundService`, `WalletPaymentService` |
| Driver earnings and Operator adjustments (Parts 19 and 20) | `src/modules/earning/`, `src/modules/operator-finance/` |
| Two administrators, audit log, permissions, Global Settings, outbox, notifications, BullMQ | `src/modules/approvals/`, `admin/`, `settings/`, `events/`, `notification/`, `src/queues/` |
| Permission codes `admin:cancellation:view`, `admin:no-show:review`, `admin:refund:*`, `admin:refund-dispute:resolve` | `admin-permission-catalogue.ts` |

### Other findings

| Class | Finding |
|---|---|
| Partially implemented | Part 13 stored a free-text reason and a fee reference, and refunded paid Rides itself (`ride.refund.service.ts`). That service is replaced by Part 21, so a Ride cannot be refunded twice |
| Missing | Policies, fees, reason codes, no-shows, refund requests, approvals, disputes, histories, and their APIs and jobs |
| Needs modification | `REFUND_APPROVAL` was used by Part 17 only; it is now shared, told apart by subject. The arrival check did not keep its evidence |
| Conflict | §21 step 6 puts a refund that needs approval in `REQUIRES_REVIEW`; §11 keeps that status for uncertain results. The code keeps §11: a refund waiting for approval is `PENDING` with `approvalStatus: AWAITING_APPROVAL` |
| Conflict | §2.2 lists Part 13 problems that were already fixed. Nothing was changed for them |
| Duplication avoided | No second provider webhook (§13.5), no second gateway call, no stored balance |
| Blocked by business decision | See the table below |

### Risks

- **Schema migration.** One additive migration. No existing column changes.
- **Double refund.** The old and the new path never run together, each refund has one key at the
  provider, and money is reserved under the Ride's lock.
- **Uncertain results.** A timeout is never treated as a failure and never sent again.

## Open business decisions (spec §30)

Nothing here was decided in code. Each default is the safe one: **as shipped, a cancellation is free, a
Ride that ended without a trip is refunded in full, and no-shows are not recorded.**

| Decision | Setting | Default |
|---|---|---|
| Fee policy, free statuses, waiting time, no-show fee (1-4) | Policies (data) and `CANCELLATION_FEES_ENABLED` | None is seeded; `false`: every fee is zero |
| Compensation for Drivers, who receives the fee, its split (5, 19, 20) | `allocation` of a policy and `CANCELLATION_COMPENSATION_ENABLED` | `false`: nobody is credited |
| Driver performance or account status (6) | - | Never changed. A Driver's fee is recorded for review, never charged |
| Cases that need approval (7) | `requiresApproval` of a policy | None |
| Emergency termination (8) | `rides.in_progress_cancellation.enabled` (Part 13) and a policy with `EMERGENCY_TERMINATION` | Off. The money of a started trip is always left to a person |
| Customer and Driver cancel together (9) | - | The first one is recorded; the second gets the cancelled Ride back |
| Automatic refund threshold (10) | `REFUND_AUTO_APPROVAL_MAX_AMOUNT`, `REFUND_SUPER_ADMIN_MIN_AMOUNT` | `0`, `0`: every request needs an administrator |
| Refund methods (11) | `REFUND_TO_WALLET_ENABLED` | `false`: money goes back the way it was paid |
| Partial refunds (12, 26) | Capability of the provider (Part 17) | Refused when the provider cannot do it |
| Processing time (13) | - | Not stated to anyone |
| Requests after a completed Ride (14) | `REFUND_COMPLETED_RIDE_REQUESTS_ENABLED` | `false` |
| Evidence for no-show disputes (15) | `NO_SHOW_DISPUTES_ENABLED` | `false` |
| Duplicate payments (16) | - | One payment per Ride (Part 17). `DUPLICATE_PAYMENT` is a refund and dispute reason that a person decides |
| Refund after a settlement or payout (17, 23, 24) | `OPERATOR_REFUND_ADJUSTMENT_ENABLED`, `DRIVER_EARNING_REFUND_ADJUSTMENT_ENABLED` | `false`: Parts 19 and 20 hold the record for a person |
| Who bears the fee (18) | `feePayer` of a policy | `CUSTOMER` |
| Effect of a refund on earnings and revenue (21, 22) | The same two flags | Owned by Parts 19 and 20 |
| Chargeback losses (25) | Part 20 | Held for a person |
| Void, refund status, retries (27-29) | Part 17 | An uncertain result waits for the provider or a person |
| No-shows (3, 4, 15) | `NO_SHOW_CUSTOMER_ENABLED`, `NO_SHOW_DRIVER_ENABLED`, `NO_SHOW_DRIVER_DETECTION_ENABLED` | `false` |
| Portuguese consumer law, VAT, invoicing, retention (30-33) | - | Not decided. No invoice, tax or retention rule was built |

## Additions to the endpoint list of the spec

§13 lists no route for actions that other sections require. These were added:

| Route | Needed by |
|---|---|
| `/admin/cancellation-policies` and its actions | §6: policies must be configurable and versioned |
| `POST /admin/cancellations/:cancellationId/{review,reason-correction,fee-adjustments}` | §4, §5.5 and §7.4 |
| `POST /rides/:rideId/driver-no-show` | §8.2: the Customer reports it |
| `POST …/cancellation/disputes` for Customer, Driver and Operator | §22: fees, no-shows and adjustments can be disputed |
| `GET /operator/cancellations`, `/fleet/cancellations` and `/summary` | §3.3 and §3.4 |

## Known gaps

- Rides that ended before Part 21 was deployed get their record when the job next touches them, for the
  last `CANCELLATION_REFUND_LOOKBACK_DAYS` only.
- A Ride with a fee agreed outside the platform (`cancellationFeeReference` sent by an administrator)
  is not settled automatically.
- An uncertain refund has no route that forces a result.
- Cancelling dispatch (`POST /admin/dispatch/rides/:rideId/cancel`) is not a Ride cancellation and is not
  recorded here.
