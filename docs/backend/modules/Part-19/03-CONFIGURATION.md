# 03 - Configuration

Validated in `src/config/env.ts`; available as `config.driverEarnings` and `config.driverPayouts`.

| Key | Default | Meaning |
|---|---|---|
| `DRIVER_PAYOUT_RESPONSIBILITY` | `UNCONFIRMED` | `UNCONFIRMED`, `PLATFORM` or `OPERATOR`. Only `PLATFORM` posts the payable and allows payouts |
| `DRIVER_EARNING_AVAILABILITY_ENABLED` | `false` | Lets pending earnings become available |
| `DRIVER_EARNING_AVAILABILITY_DELAY_HOURS` | `0` | Wait after the Ride was completed |
| `DRIVER_EARNING_REQUIRE_PAYMENT_CONFIRMATION` | `true` | The Customer payment must be captured first. A partly refunded payment counts once the refund was taken from the earning |
| `DRIVER_EARNING_REFUND_ADJUSTMENT_ENABLED` | `false` | Reduce the earning in proportion to a refund. When off, the refunded earning is held for review |
| `DRIVER_EARNING_HOLD_ON_ACCOUNT_SUSPENSION` | `false` | Hold unpaid earnings while the Driver is suspended |
| `OPERATOR_EARNING_POLICY_MANAGEMENT_ENABLED` | `false` | Operators manage policies for their own Drivers. Only with responsibility `OPERATOR` may they activate or deactivate one |
| `DRIVER_PAYOUTS_ENABLED` | `false` | Allows payout requests |
| `DRIVER_PAYOUT_PROVIDER` | `NONE` | `NONE` or `MOCK` (refused in production) |
| `DRIVER_PAYOUT_WEBHOOK_SECRET` | - | Signature secret of the mock provider |
| `DRIVER_PAYOUT_APPROVAL_MODE` | `ADMIN` | `ADMIN`, `THRESHOLD` or `AUTOMATIC` |
| `DRIVER_PAYOUT_AUTO_APPROVAL_MAX_AMOUNT` | `0` | Limit for `THRESHOLD` |
| `DRIVER_PAYOUT_OPERATOR_REVIEW_ENABLED` | `false` | The Operator reviews first |
| `DRIVER_PAYOUT_CANCELLATION_ENABLED` | `false` | Drivers may cancel an unsent payout |
| `DRIVER_PARTIAL_PAYOUTS_ENABLED` | `false` | Allows less than the whole balance |
| `DRIVER_PAYOUT_MIN_AMOUNT` / `DRIVER_PAYOUT_MAX_AMOUNT` | `0.01` / `0` | Limits in EUR; `0` is no maximum |
| `DRIVER_PAYOUT_MAX_OPEN_REQUESTS` | `1` | Open payouts per Driver |
| `DRIVER_PAYOUT_PROVIDER_TIMEOUT_MS` | `15000` | After this the result is uncertain |
| `DRIVER_PAYOUT_STUCK_MINUTES` | `30` | After this an unanswered payout goes to review |
| `DRIVER_EARNING_RECOVERY_LOOKBACK_DAYS` | `30` | How far back missing earnings are looked for |
| `DRIVER_EARNINGS_MAINTENANCE_INTERVAL_SECONDS` | `60` | Job interval |
| `DRIVER_EARNINGS_RECONCILIATION_INTERVAL_MINUTES` | `60` | Reconciliation interval |
| `DRIVER_EARNINGS_ESCALATE_AFTER_RUNS` | `3` | Runs before a finding is escalated |
| `DRIVER_EARNINGS_BATCH_SIZE` | `200` | Records per step |

## Going live

1. Record the approved decisions of [01](../../archive/Part-19/01-AUDIT-AND-DECISIONS.md).
2. Create and activate at least one earning policy. Rides completed before its start date keep no policy.
3. Set `DRIVER_PAYOUT_RESPONSIBILITY`. With `PLATFORM`, the job posts the payable of every earlier
   earning once.
4. Turn on availability, then payouts once a real provider adapter exists.
