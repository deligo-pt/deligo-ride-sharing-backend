# Part 17 — Configuration & Seed

Part 17 uses environment-derived configuration exposed through `config.payment` in
`src/config/index.ts` and parsed in `src/config/env.ts`. No Global Settings rows are added; gateway
credentials are never stored in ordinary settings or audit metadata.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PAYMENT_DEFAULT_PROVIDER` | `REDUNIQ` | Provider key used when a payment does not specify one. Use `MOCK` for local simulation when desired. |
| `PAYMENT_CURRENCY_SUPPORTED` | `EUR` | Comma-separated supported currencies. |
| `PAYMENT_MAX_AMOUNT` | `9999999999.99` | Upper bound for a single payment/refund amount. |
| `PAYMENT_SESSION_TTL_MINUTES` | `30` | Hosted payment session / action expiration TTL. |
| `PAYMENT_AUTHORIZATION_TTL_MINUTES` | `1440` | Authorization validity window before capture. |
| `PAYMENT_MAX_RETRIES` | `3` | Bounded automatic retries for retryable failures / webhook recovery. |
| `PAYMENT_RETRY_BASE_MS` | `60000` | Base exponential backoff for automatic retries. |
| `PAYMENT_RETRY_MAX_MS` | `3600000` | Cap for retry backoff. |
| `PAYMENT_STUCK_THRESHOLD_MINUTES` | `15` | Age before a stuck `INITIATED`/`PROCESSING` payment is escalated as a discrepancy. |
| `PAYMENT_REFUND_STUCK_THRESHOLD_MINUTES` | `30` | Age before a pending/processing refund is escalated. |
| `PAYMENT_RECONCILIATION_BATCH_SIZE` | `100` | Batch size for reconciliation/recovery queries. |
| `PAYMENT_MAINTENANCE_INTERVAL_SECONDS` | `60` | `payment-maintenance` BullMQ scheduler interval. |
| `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` | `300` | Timestamp tolerance for replay protection where the provider supplies a timestamp. |

`.env.example` documents these values; no real RedUniq credentials are assumed or required locally.

## Gateway configuration

- `PaymentGateway` exposes non-secret metadata (`provider`, `environment`, `capabilities`,
  `supportedCurrencies`) and never returns credential values.
- `RedUniqAdapter` advertises all capabilities as `false` until official RedUniq API documentation
  and credentials confirm each operation; every operation returns `CAPABILITY_UNSUPPORTED`.
- `MockPaymentGateway` is the test/local simulator used by the Part 17 suite; it has a fixed
  local-only webhook secret constant and no external calls.

## Seed

No new seed rows are required. Payment rows are created through the API or tests. Part 16 baseline
pricing configs and seeded users remain unchanged.
