# 05 - Workflows

## Earning

1. `ride.completed` or `fare.final.calculated` arrives. The Ride, its assignment and the final fare are
   read again from the database.
2. The policy active when the Ride was completed is chosen. When several match, the most specific wins:
   Operator, then contract type, then ride type.
3. Gross = the sum of the parts its type uses: fixed amount, percentage of the eligible fare components
   (without included tax), rate x km, rate x minutes. Net = gross - commission - deduction, never below 0.
4. The earning, its history, the ledger journal and `earning.created` are written in one transaction.
   `rideId` is unique, so repeated events change nothing.
5. If something is missing, a `DriverEarningIssue` is stored and the job tries again.

Statuses: `PENDING` -> `AVAILABLE` -> `PARTIALLY_PAID` or `PAID`; also `ON_HOLD`, `ADJUSTED` and
`REVERSED` (final).

## Hold, release, adjustment

A hold is immediate. A release and an adjustment need a second administrator. An adjustment never
changes the original calculation and cannot take more than is still owed; `REVERSAL` cancels exactly
what is left.

**Fare adjustments and refunds.** An approved `fare.adjusted`, or a `payment.refund.succeeded` when the
refund flag is on, moves the earning towards its share of the fare the customer actually keeps paying,
once per source reference. A refund that follows a lowered fare pays that reduction out, so it is not
counted twice. Changes that arrive before the earning exists are applied when it is created. With the
refund flag off, the earning is held (`REFUND_REVIEW_REQUIRED`) and unsent payouts that include it
are rejected.
Money already paid becomes a debt that the next payout in the same Operator context recovers.

**Cancellation fee.** When Part 21 shares a collected cancellation fee, the Driver gets an earning for the
cancelled Ride, under the policy in force then. Without a policy nothing is created and Part 21 keeps the
share for review.

## Payout

1. **Request.** Under the Driver's lock: check flags, account, verified destination, limits and
   balance, then reserve the amount on the oldest earnings. One payout covers one Operator context.
2. **Review.** Optional Operator review, then approval according to `DRIVER_PAYOUT_APPROVAL_MODE`.
3. **Send.** The job checks everything again. If something changed, the payout goes back to
   `PENDING_REVIEW`. The provider is called outside the transaction, always with the payout reference
   as its idempotency key.
4. **Result.** Success consumes the reservation and posts the journal. A confirmed failure returns the
   money. **A timeout or unclear answer is `REQUIRES_REVIEW`, never `FAILED`**: the money stays reserved.
5. **Retry.** A failed payout reserves its money again. An uncertain one is sent again only after the
   provider confirms it never received it, and only while the Driver is active, the account is verified
   and the reserved earnings still cover it; otherwise the answer is `PAYOUT_NOT_RETRYABLE`.
6. **Override.** Two administrators, with evidence, settle an uncertain payout, or record that the bank
   returned a completed one. A returned transfer is not retried; the Driver makes a new request.

## Ledger journals

| When | Debit | Credit |
|---|---|---|
| Earning | `RIDE_PAYMENT_CLEARING` | `DRIVER_PAYABLE` |
| Positive adjustment | `FINANCIAL_ADJUSTMENT` | `DRIVER_PAYABLE` |
| Negative adjustment | `DRIVER_PAYABLE` | `FINANCIAL_ADJUSTMENT` |
| Refund adjustment | `DRIVER_PAYABLE` | `REFUND_CLEARING` |
| Payout succeeded | `DRIVER_PAYABLE` | `DRIVER_PAYOUT_CLEARING` |
| Transfer returned | The payout journal is reversed | |

Commission is not posted: revenue recognition is an open decision.

## Job `driver-earnings-maintenance`

Every cycle: recover missing earnings, confirm the responsibility, make earnings available, release
stale reservations, send approved payouts, ask the provider about open ones, write the daily report,
and reconcile when due. Every step can be repeated or run on several workers.

Reconciliation checks: `MISSING_LEDGER_POSTING`, `LEDGER_AMOUNT_MISMATCH`, `PAYABLE_BALANCE_MISMATCH`,
`ADJUSTMENT_MISMATCH`, `PAYOUT_LEDGER_MISMATCH`, `STALE_RESERVATION`, `UNCERTAIN_PAYOUT`,
`REFUND_REVIEW_REQUIRED`. A finding is never corrected automatically.
