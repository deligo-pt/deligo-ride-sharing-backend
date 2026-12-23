# Part 19 — Driver Earnings & Payout Workflow

```mermaid
flowchart TD
  A[ride.completed / fare.final.calculated] --> B{Driver, final fare, association and policy found?}
  B -->|No| B1[(DriverEarningIssue)] --> B2[Maintenance job tries again]
  B2 --> B
  B -->|Yes| C[(One earning per Ride, PENDING, policy snapshot)]
  C --> D{Responsibility = PLATFORM?}
  D -->|Yes| E[(Journal Dr ride payment clearing / Cr driver payable)]
  D -->|No| E1[Recorded only, nothing posted or payable]
  E --> F{Availability on, delay over, payment captured?}
  F -->|No| C
  F -->|Yes| G[AVAILABLE]

  G --> H[Driver POST /driver/payouts + Idempotency-Key]
  H --> I{Flags, verified account, limits, balance?}
  I -->|No| I1[4xx with code]
  I -->|Yes| J[(Payout REQUESTED, amount reserved)]
  J --> K[Optional Operator review]
  K --> L{Two administrators approve?}
  L -->|Rejected| L1[REJECTED, money returned]
  L -->|Yes| M[APPROVED] --> N[Job checks again, PROCESSING, provider call]
  N -->|Success| O[(SUCCEEDED, journal Dr driver payable / Cr payout clearing)]
  N -->|Confirmed failure| P[FAILED, money returned, may be retried]
  N -->|Timeout or unclear| Q[REQUIRES_REVIEW, money stays reserved]
  Q -->|Provider answers or webhook| N
  Q -->|Override by two administrators with evidence| O
  Q -->|Override by two administrators with evidence| P

  R[payment.refund.succeeded] --> S{Refund rule on?}
  S -->|Yes| T[Proportional adjustment, or a debt when already paid]
  S -->|No| U[Earning held, REFUND_REVIEW_REQUIRED finding]
  V[fare.adjusted] --> T
```

Cash Rides get no earning (prepaid-only). Operators may activate or deactivate a policy only when the
responsibility is `OPERATOR`.

Every flag is off by default: the backend then only calculates and records earnings. Details:
[docs/backend/modules/Part-19](../modules/Part-19/README.md).
