# Part 18 — Wallet & Transaction Management Workflow

```mermaid
flowchart TD
  A[Customer POST /wallet/top-up + Idempotency-Key] --> B{Flag on, amount 5-500, wallet ACTIVE, balance+pending+amount <= 1000?}
  B -->|No| B1[400/403/409 with code]
  B -->|Yes| C[(PENDING top-up WTX + pendingBalance)]
  C --> D[Part 17 Payment purpose=WALLET_TOP_UP]
  D --> E{Part 17 outcome}
  E -->|payment.captured / succeeded| F[Consumer re-reads Payment]
  F --> G[(Journal Dr gateway clearing / Cr wallet liability)]
  G --> H[COMPLETED, pending -> balance, wallet.transaction.completed]
  E -->|cancelled / expired| I[CANCELLED or FAILED, pendingBalance cleared]
  E -->|failed, non-terminal| J[Ignored, payment may be retried]

  K[Customer POST /wallet/payments rideId<br/>estimate when booked, final fare when completed] --> L{walletAmount covers fare?}
  L -->|Full| M[(Atomic debit + Payment provider=WALLET SUCCEEDED)]
  L -->|Split| N[(Reservation + Part 17 payment for remainder)]
  N --> O{External part}
  O -->|captured| P[Consume reservation, RIDE_PAYMENT]
  O -->|cancelled / expired / sweep| Q[Release reservation]

  R[refund.requested destination=WALLET] --> S[Credit once per refundReference, bounded by original]
  T[Admin POST /admin/wallets/:id/adjustments] --> U[(WalletAdjustment + approval PENDING)]
  U --> V{Second admin approves?}
  V -->|Yes| W[ADJUSTMENT movement posted once]
  V -->|No / maker| X[Refused]

  Y[wallet-maintenance every 60s] --> Z[Expire reservations, recover top-ups and split payments, reconcile when due]
```

A paid ride that ends without a trip is credited or released automatically (prepaid-only refunds).

Statuses: `ACTIVE` all; `FROZEN` system credits, admin, release; `SUSPENDED` admin, release;
`CLOSED` release only, terminal, needs zero balance/reserved/pending.

Part 19 posts Driver earnings and payouts to the same ledger: see
[Part 19](./19-part-19-driver-earnings-and-payouts-workflow.md).
