# 02 - Configuration & Seed

All keys are optional and validated in `src/config/env.ts`; they appear under `config.wallet`.

| Key | Default | Meaning |
|---|---|---|
| `WALLET_TOP_UP_ENABLED` | `false` | Allows `POST /wallet/top-up` |
| `WALLET_PAYMENT_ENABLED` | `false` | Allows `POST /wallet/payments` (full wallet payment) |
| `WALLET_SPLIT_PAYMENT_ENABLED` | `false` | Allows `walletAmount` (part wallet, part Part 17 payment) |
| `WALLET_TOP_UP_MIN_AMOUNT` | `5` | Minimum top-up, EUR |
| `WALLET_TOP_UP_MAX_AMOUNT` | `500` | Maximum top-up, EUR |
| `WALLET_MAX_BALANCE` | `1000` | Balance plus pending top-ups may not exceed this |
| `WALLET_RESERVATION_TTL_MINUTES` | `30` | Reservation lifetime before the sweep releases it |
| `WALLET_PENDING_TOP_UP_STUCK_MINUTES` | `60` | Pending top-ups older than this are recovered |
| `WALLET_STUCK_TRANSACTION_MINUTES` | `15` | A pending transaction older than this is a reconciliation finding |
| `WALLET_MAINTENANCE_INTERVAL_SECONDS` | `60` | Maintenance job cadence |
| `WALLET_RECONCILIATION_INTERVAL_MINUTES` | `60` | Scheduled reconciliation cadence |
| `WALLET_RECONCILIATION_BATCH_SIZE` | `500` | Wallets checked per batch |
| `WALLET_RECONCILIATION_ESCALATE_AFTER_RUNS` | `3` | Runs a finding survives before escalation |

There is no balance expiry and no withdrawal endpoint.

## Seeded chart of accounts

`CUSTOMER_WALLET_LIABILITY`, `PAYMENT_GATEWAY_CLEARING`, `RIDE_PAYMENT_CLEARING`, `REFUND_CLEARING`,
`PROMOTIONAL_CREDIT`, `FINANCIAL_ADJUSTMENT`, `DRIVER_PAYABLE`, `OPERATOR_PAYABLE`, `PLATFORM_REVENUE`.
The set is provisional until Parts 19 and 20 confirm theirs; the migration seeds it, `prisma/seed.dev.ts`
needs no wallet change beyond the existing referral reward.

## Permission

`admin:wallet:status-change` (Tier 3, step-up scope `FINANCIAL_ADJUSTMENT`) was added to the catalogue.
