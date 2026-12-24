# 02 - Database Schema

Migration `20261224180000_part21_cancellation_refund` (additive). Schema:
`prisma/schema/cancellation-refund.prisma`.

| Model | Table | Purpose |
|---|---|---|
| `CancellationPolicy` | `cancellation_policies` | One version of a policy. Unique `[policyKey, version]` |
| `RideCancellation` | `ride_cancellations` | Who, why, when, the policy snapshot and the outcome |
| `CancellationFee` | `cancellation_fees` | Calculation, allocation, what is due and what was collected |
| `CancellationHistory` | `cancellation_history` | Every step around a cancellation, fee, waiting time and no-show |
| `Refund` | `refunds` | The decision: amount, method, reason, approval, status, snapshots |
| `RefundAttempt` | `refund_attempts` | The instruction to Part 17 or 18 and its cleaned answer |
| `RefundHistory` | `refund_history` | Every change of a refund |
| `RideNoShow` | `ride_no_shows` | Report, evidence, waiting time and review |
| `RefundDispute` | `refund_disputes` | A dispute and its decision |
| `CancellationAdjustmentInstruction` | `cancellation_adjustment_instructions` | A share of a collected fee for Part 19 or 20 |

A refund of a payment made with wallet and card is two `Refund` rows with one `requestReference`.
`PaymentRefund.refundId` (Part 17) points at `Refund.id`.

## Rules in the database

- One cancellation per Ride that was not rejected, one fee per cancellation, one active version per
  policy, one no-show per Ride, type and person, and one open dispute per person and reason.
- The rules of a policy, the original cancellation, the fee calculation, the refund request, the no-show
  report and the dispute text cannot be changed (triggers). None of these rows can be deleted.
- Both history tables are append-only.
- A refund is positive, is executed only once it is approved, and is never approved by the person who
  asked for it (check constraints).
- `rides` cannot be deleted while Part 21 records point at it.
- Money is `Decimal(12,2)`; rates have four decimals.
