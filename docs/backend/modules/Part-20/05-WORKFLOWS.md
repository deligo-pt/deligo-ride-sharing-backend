# 05 - Workflows

## Agreement

`DRAFT` -> `PENDING_APPROVAL` -> `ACTIVE` -> `SUSPENDED`, `EXPIRED` or `TERMINATED`. New terms are a
new version, which closes the current one at its own start. An agreement never applies to the past:
one approved after its start date begins at the approval.

## Revenue

1. An event arrives. The Ride, final fare, payment, association and Driver earning are read again.
2. The agreement in force when the Ride was completed is used. None, two, or a suspended one gives an
   `OperatorRevenueIssue`, which the job retries.
3. Gross = the eligible fare components, without included tax. Commission and share follow the
   agreement; the Driver earning is subtracted only with `ELIGIBLE_FARE_LESS_DRIVER_EARNING`. An
   allocation above the gross is refused, not capped.
4. The record, its snapshots and `operator.revenue.recorded` are written in one transaction.
5. `CONFIRMED` once the payment is collected; the payable is posted at that moment. Then
   `AVAILABLE_FOR_SETTLEMENT`, `PARTIALLY_SETTLED`, `SETTLED`. Also `ON_HOLD`, `ADJUSTED`, `REVERSED`.

## Holds, refunds, chargebacks, adjustments

- A hold on a revenue, an amount or the whole Operator is immediate and never changes what is owed.
  Its release needs a second administrator.
- **Refund.** With the flag on, the revenue is reduced in the proportion refunded / final fare. With
  it off, the revenue is held. When a person releases that hold, the refund counts as decided and is
  never deducted automatically later.
- **Chargeback.** The revenue is held from the first report. A dispute that is won releases it. A
  deduction happens only after the final allocation and with the flag on. If the chargeback is
  reversed later, the deduction is given back, also on a revenue that it had reversed in full.
- **Adjustment.** Always needs a second administrator. Money already settled becomes a negative
  balance that the next settlement recovers. `SETTLEMENT_REVERSAL` returns a completed settlement to
  the payable and leaves the settlement itself unchanged.
- **Cancellation fee.** The Operator's share, sent by Part 21, is a `COMMERCIAL_CREDIT` without a second
  administrator. Without an agreement nothing is created and Part 21 keeps the share for review.
- A change to reserved money cancels the unsent settlement that holds it.

## Settlement

1. **Request** by the Operator, or by the job for a closed period. Under the Operator's lock: flags,
   Operator status, agreement, configuration, verified account, holds, open findings, minimum and
   balance. The amount is reserved, oldest first.
2. **Approval** as configured. The approval is bound to a hash of the calculation and the account.
3. **Transfer.** The job checks everything again. If the account, a hold or the payable changed, the
   approval is withdrawn (`PENDING_REVIEW`). The settlement reference is the provider's key.
4. **Result.** Success consumes the reservation and posts the journal. A confirmed failure releases it.
   **A timeout or unclear answer is `REQUIRES_REVIEW`, never `FAILED`**: the money stays reserved.
5. **Retry.** A failed settlement reserves the same records again. An uncertain one is sent again only
   after the provider confirms that it never arrived.
6. **Webhook.** Verified, counted once. A late or contradicting report never moves money; it is
   recorded for review.

**Schedule.** Periods are whole Lisbon days, summer time included. A closed period is settled once. One
below the minimum, or with nothing to settle, is `SKIPPED` and its money waits for the next. One that
is blocked stays `PENDING` and is tried again.

## Ledger journals

| When | Debit | Credit |
|---|---|---|
| Revenue confirmed | `RIDE_PAYMENT_CLEARING` | `OPERATOR_PAYABLE` |
| Positive adjustment | `FINANCIAL_ADJUSTMENT` | `OPERATOR_PAYABLE` |
| Negative adjustment | `OPERATOR_PAYABLE` | `FINANCIAL_ADJUSTMENT` |
| Refund, chargeback | `OPERATOR_PAYABLE` | `REFUND_CLEARING` |
| Chargeback reversed | `REFUND_CLEARING` | `OPERATOR_PAYABLE` |
| Settlement succeeded | `OPERATOR_PAYABLE` | `OPERATOR_SETTLEMENT_CLEARING` |
| Settlement reversed | `OPERATOR_SETTLEMENT_CLEARING` | `OPERATOR_PAYABLE` |

Platform commission is recorded on the revenue but not posted: its recognition is an open decision.

## Job `operator-finance-maintenance`

Every cycle: expire agreements, recover missing revenue, apply pending refunds and disputes, confirm
revenue, post waiting adjustments, make revenue available, close periods, create and send settlements,
ask the provider about open ones, send missed notices, write daily statements, and reconcile when due.
Every step can be repeated or run on several workers.

Reconciliation checks: `MISSING_LEDGER_POSTING`, `LEDGER_AMOUNT_MISMATCH`, `PAYABLE_BALANCE_MISMATCH`,
`ADJUSTMENT_MISMATCH`, `SETTLEMENT_LEDGER_MISMATCH`, `STALE_RESERVATION` (these block new settlements
of the Operator), `UNCERTAIN_SETTLEMENT`, `REFUND_REVIEW_REQUIRED`, `CHARGEBACK_REVIEW_REQUIRED`. A
finding is never corrected automatically and closes itself once the records agree.
