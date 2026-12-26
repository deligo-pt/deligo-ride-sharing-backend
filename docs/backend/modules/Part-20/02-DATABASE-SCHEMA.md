# 02 - Database Schema

Migration `20261224120000_part20_operator_revenue_settlement` (additive). Schema:
`prisma/schema/operator-finance.prisma`.

| Model | Table | Purpose |
|---|---|---|
| `OperatorCommercialAgreement` | `operator_commercial_agreements` | One version of an agreement. Unique `[agreementKey, version]` |
| `OperatorRevenue` | `operator_revenues` | One per Ride (`rideId` unique): amounts, fare, earning and agreement snapshots, calculation, status |
| `OperatorRevenueIssue` | `operator_revenue_issues` | A completed Ride without revenue, and why |
| `OperatorPayableTransaction` | `operator_payable_transactions` | One row per ledger journal: which Operator it belongs to, type and direction |
| `OperatorSettlementConfiguration` | `operator_settlement_configurations` | Schedule, minimum and approval, with effective dates |
| `OperatorSettlementPeriod` | `operator_settlement_periods` | A closed period. Unique `[operatorId, periodEnd]` |
| `OperatorSettlement` | `operator_settlements` | Amounts, frozen calculation and destination, status |
| `OperatorSettlementAllocation` | `operator_settlement_allocations` | The reservation: how much of which revenue or adjustment |
| `OperatorSettlementAttempt` | `operator_settlement_attempts` | Every call to the provider |
| `OperatorSettlementWebhookEvent` | `operator_settlement_webhook_events` | Processed webhooks. Unique `[provider, eventId]` |
| `OperatorSettlementAdjustment` | `operator_settlement_adjustments` | Signed amount, type, approval |
| `OperatorSettlementDestination` | `operator_settlement_destinations` | Encrypted account, masked form, fingerprint, verification |
| `OperatorFinancialHold` | `operator_financial_holds` | On a revenue, an amount, or the whole Operator |
| `OperatorChargebackCase` | `operator_chargeback_cases` | Latest stage of a dispute |
| `OperatorSettlementHistory` | `operator_settlement_history` | Every change of a settlement |
| `OperatorFinanceHistory` | `operator_finance_history` | Every change of the other records |
| `OperatorFinanceReconciliationRecord` | `operator_finance_reconciliation_records` | Findings, with repeats and escalation |
| `OperatorFinanceReport` | `operator_finance_reports` | One statement per Operator and Lisbon day |

## Rules in the database

- The calculation of a revenue, an agreement that left `DRAFT`, and the amounts, calculation,
  destination and key of a settlement cannot be changed (triggers). These records cannot be deleted.
- Both history tables and `operator_payable_transactions` are append-only.
- One open settlement per Operator, one active reservation per revenue or adjustment, one default
  account per Operator, and one reversal per settlement (partial unique indexes).
- The maker and the approver of an adjustment differ (check constraint).
- Adjustments can never make a revenue negative.
- Money is `Decimal(12,2)` or wider; rates have four decimals.
- `ledger_accounts` gains `OPERATOR_SETTLEMENT_CLEARING`; `MakerCheckerActionType` gains
  `OPERATOR_AGREEMENT_APPROVAL`; `FleetManagerPermission` gains `OPERATOR_FINANCE_VIEW` and
  `OPERATOR_SETTLEMENT_VIEW`.
