# 02 - Database Schema

Migrations `20261222090000_part19_driver_earnings` and `20261222120000_part19_payout_destination_guard`
(additive), and `20261223000000_part19_fare_adjustment_source`, which adds `FARE_ADJUSTMENT` to
`DriverEarningAdjustmentSource`. Schema: `prisma/schema/driver-earnings.prisma`.

| Model | Table | Purpose |
|---|---|---|
| `DriverEarningPolicy` | `driver_earning_policies` | One version of a policy. Unique `[policyKey, version]`. `DRAFT`, `ACTIVE`, `INACTIVE`, `SUPERSEDED` |
| `DriverEarning` | `driver_earnings` | One per Ride (`rideId` unique): amounts, policy snapshot, calculation breakdown, status, Operator context |
| `DriverEarningHistory` | `driver_earning_history` | Every change, with actor and reason |
| `DriverEarningAdjustment` | `driver_earning_adjustments` | Signed amount, source (`ADMIN`, `REFUND` or `FARE_ADJUSTMENT`), approval |
| `DriverEarningIssue` | `driver_earning_issues` | A completed Ride without an earning, and why |
| `DriverPayoutDestination` (+ `History`) | `driver_payout_destinations` | Encrypted account, last four characters, fingerprint, verification |
| `DriverPayout` (+ `History`) | `driver_payouts` | Request, status, masked destination snapshot |
| `DriverPayoutAttempt` | `driver_payout_attempts` | Every call to the provider |
| `DriverPayoutAllocation` | `driver_payout_allocations` | The reservation: how much of which earning a payout holds |
| `DriverPayoutWebhookEvent` | `driver_payout_webhook_events` | Processed webhooks. Unique `[provider, eventId]` |
| `DriverFinanceReconciliationRecord` | `driver_finance_reconciliation_records` | Findings, with repeats and escalation |
| `DriverFinanceReport` | `driver_finance_reports` | One summary per UTC day |

## Rules in the database

- The calculation of an earning, a policy that left `DRAFT`, and the account details of a destination
  cannot be changed (triggers). History tables are append-only.
- Money is `Decimal(12,2)`; rates have four decimals.
- `ledger_accounts` gains `DRIVER_PAYOUT_CLEARING`.
- `paidAmount` may be negative: a payout that recovers a debt settles a negative amount on that earning.
