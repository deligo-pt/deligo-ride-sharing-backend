# 03 - Configuration

Validated in `src/config/env.ts`; available as `config.operatorFinance` and
`config.operatorSettlements`.

| Key | Default | Meaning |
|---|---|---|
| `OPERATOR_REVENUE_ENABLED` | `false` | Calculate revenue for completed Rides |
| `OPERATOR_PAYABLE_RECOGNITION` | `UNCONFIRMED` | `ON_CONFIRMATION` posts the payable when the payment is collected. Needed for settlements |
| `OPERATOR_REVENUE_AVAILABILITY_ENABLED` | `false` | Lets confirmed revenue become available for settlement |
| `OPERATOR_REVENUE_AVAILABILITY_DELAY_HOURS` | `0` | Wait after the Ride was completed |
| `OPERATOR_AGREEMENT_APPROVAL_REQUIRED` | `true` | An agreement needs a second administrator |
| `OPERATOR_REFUND_ADJUSTMENT_ENABLED` | `false` | Reduce revenue in proportion to a refund. When off, the revenue is held |
| `OPERATOR_CHARGEBACK_ADJUSTMENT_ENABLED` | `false` | Deduct a chargeback after its final allocation. When off, the revenue is held |
| `OPERATOR_SETTLEMENTS_ENABLED` | `false` | Allows settlements |
| `OPERATOR_SETTLEMENT_PROVIDER` | `NONE` | `NONE` or `MOCK` (refused in production) |
| `OPERATOR_SETTLEMENT_WEBHOOK_SECRET` | - | Signature secret of the mock provider, at least 16 characters |
| `OPERATOR_SETTLEMENT_SELF_SERVICE_ENABLED` | `false` | Operators request and cancel settlements |
| `OPERATOR_SETTLEMENT_AUTOMATIC_ENABLED` | `false` | Close periods and create their settlements |
| `OPERATOR_SETTLEMENT_PARTIAL_ENABLED` | `false` | Allows less than the whole available payable |
| `OPERATOR_SETTLEMENT_INACTIVE_OPERATOR_ENABLED` | `false` | Settle an Operator that is not `APPROVED` |
| `OPERATOR_SETTLEMENT_APPROVAL_MODE` | `ADMIN` | `ADMIN`, `SUPER_ADMIN`, `THRESHOLD`, `CONTRACT` or `AUTOMATIC` |
| `OPERATOR_SETTLEMENT_AUTO_APPROVAL_MAX_AMOUNT` | `0` | Limit for `THRESHOLD` |
| `OPERATOR_SETTLEMENT_SUPER_ADMIN_MIN_AMOUNT` | `0` | From this amount a `SUPER_ADMIN` must approve, in every mode; `0` is never |
| `OPERATOR_SETTLEMENT_PROVIDER_TIMEOUT_MS` | `15000` | After this the result is uncertain |
| `OPERATOR_SETTLEMENT_STUCK_MINUTES` | `30` | After this an unanswered settlement goes to review |
| `OPERATOR_FINANCE_RECOVERY_LOOKBACK_DAYS` | `30` | How far back missing revenue is looked for |
| `OPERATOR_FINANCE_MAINTENANCE_INTERVAL_SECONDS` | `60` | Job interval |
| `OPERATOR_FINANCE_RECONCILIATION_INTERVAL_MINUTES` | `60` | Reconciliation interval |
| `OPERATOR_FINANCE_ESCALATE_AFTER_RUNS` | `3` | Runs before a finding is escalated |
| `OPERATOR_FINANCE_BATCH_SIZE` | `200` | Records per step |

`CONTRACT` follows `approvalRequired` of the Operator's settlement configuration. In every mode,
`approvalRequired: true` forces an approval: a configuration can only ask for more.

In production, `OPERATOR_SETTLEMENTS_ENABLED=true` needs a real provider, and none exists yet.

## Going live

1. Record the approved decisions of [01](../../archive/Part-20/01-AUDIT-AND-DECISIONS.md).
2. Create and approve one agreement per Operator. Rides completed before it applies get no revenue.
3. Turn on `OPERATOR_REVENUE_ENABLED` and compare the results with the agreements.
4. Set `OPERATOR_PAYABLE_RECOGNITION=ON_CONFIRMATION`. The job then posts the payable of revenue that
   was confirmed earlier, once.
5. Turn on availability, give each Operator a settlement configuration, and verify its account.
6. Turn on settlements once a real provider adapter exists.
