# Part 17 — Payment Management Workflow

```mermaid
flowchart TD
  A[Customer creates Payment POST /payments] --> B{Existing Payment for Ride?}
  B -->|Yes, same idempotency key| B1[Return existing payment]
  B -->|Yes, different key/no key| B2[Return/resume existing payment]
  B -->|No| C[Validate customer, ride, amount, currency, method]
  C --> D[(Payment + fareReference + status history + payment.initiated)]
  D --> E{paymentType}
  E -->|IMMEDIATE| F[Gateway createPayment]
  E -->|AUTHORIZATION| G[Gateway authorizePayment]
  G --> H{Result}
  F --> H
  H -->|Requires action| I[REQUIRES_ACTION + hosted URL + session expiry]
  H -->|Authorized| J[AUTHORIZED + auth expiry + payment.authorized]
  H -->|Success| K[SUCCEEDED + payment.succeeded]
  H -->|Failed conclusive| L[FAILED + payment.failed]
  H -->|Timeout / ambiguous| M[PROCESSING expected state - reconcile before retry]
  I --> N[Customer confirms/resumes POST /payments/:id/confirm]
  N --> O[Gateway retrievePayment + webhook]
  O --> H
  J --> P[Part 13 completes Ride + Part 16 computes final fare]
  P --> Q[fare.final.calculated / ride.completed event]
  Q --> R{Payment found for Ride?}
  R -->|No| R1[No automatic charge - business flow owns collection timing]
  R -->|Authorized| S[Check auth expiry + compare final fare to authorized amount]
  S -->|Expired| T[EXPIRED - no capture - discrepancy/escalation]
  S -->|Final > authorized| U[Record CAPTURE_EXCEEDS_AUTHORIZATION discrepancy - no over-capture]
  S -->|Within authorized| V[Gateway capturePayment idempotently]
  V --> W[CAPTURED + payment.captured]
  V -->|Timeout| M
  V -->|Failed| X[Attempt FAILED - recover/retry safely]
  M --> Y[Webhook / reconciliation / payment-maintenance recovery]
  W --> Z[Webhook for refund / admin refund initiate]
  Z --> AA[PaymentRefund PENDING/PROCESSING/SUCCEEDED/FAILED/CANCELLED]
  AA --> AB[Derive Payment REFUND_PENDING / PARTIALLY_REFUNDED / REFUNDED]
  AB --> AC[payment.refund.requested / succeeded / failed]
```

## Webhook path

1. `POST /api/v1/webhooks/payments/:provider` receives raw body (preserved by `express.json` verify hook).
2. Gateway verifies signature/HMAC and returns normalized event.
3. Event is deduplicated by `(provider, providerEventId)` and stored sanitized.
4. Payment or refund reference resolved; amount/currency/transition validated.
5. State change + history + outbox event occur atomically under a row lock; stale/out-of-order events are ignored safely.
6. Failed verified events are retried by `payment-maintenance` with bounded attempts.

## Events published (ADR-004)

`payment.initiated`, `payment.authorized`, `payment.captured`, `payment.succeeded`, `payment.failed`,
`payment.cancelled`, `payment.refund.requested`, `payment.refund.succeeded`, `payment.refund.failed`,
`payment.disputed`.

## Boundaries

- Ride lifecycle and status: Part 13 only.
- Final payable amount and currency: Part 16 only.
- Wallet balances/ledger: Part 18 only.
- Refund eligibility and cancellation policy: Part 21 (`refundId` + idempotency key contract).
