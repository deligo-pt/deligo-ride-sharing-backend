# Part 21 — Cancellation & Refund Management Workflow

```mermaid
flowchart TD
  A[Customer, Driver or administrator cancels] --> B{Reason valid? Policy allows it?}
  B -->|No| B1[4xx with code]
  B -->|Needs an administrator| C[(PENDING_APPROVAL, 202, the Ride goes on)]
  C -->|Approved| D
  C -->|Rejected or trip started| C1[(REJECTED)]
  B -->|Yes| D[(Part 13 cancels; cancellation, policy snapshot and fee in one transaction)]
  E[No Driver, expired or unpaid] --> D
  N[No-show: verified arrival, waiting time over] --> D

  D --> F{Had the trip started?}
  F -->|Yes| F1[An administrator decides]
  F -->|No| G{Payment}
  G -->|Authorized| H[Void, or capture only the fee]
  G -->|Collected| I[(Refund PENDING: collected - refunded - reserved - fee)]
  H --> K
  I --> J[PROCESSING: Part 17 or Part 18]

  R[Customer or administrator asks for a refund] --> S[(Refund PENDING, amount reserved)]
  S --> T{Second person needed?}
  T -->|Rejected| T1[CANCELLED, amount free again]
  T -->|Approved or not needed| J

  J -->|Confirmed| K1[(SUCCEEDED)] --> K[Fee COLLECTED or OUTSTANDING]
  J -->|Refused| K2[(FAILED)]
  J -->|Timeout or unclear| K3[(REQUIRES_REVIEW, amount stays reserved)]
  K3 -->|Webhook or reconciliation| K1
  K3 -->|Webhook or reconciliation| K2
  K --> L{Compensation on?}
  L -->|Yes| M[Part 19 credits the Driver, Part 20 the Operator]
```

Every flag is off by default: cancelling is then free, no-shows cannot be reported, and a paid Ride that
never ran is refunded in full. A dispute is decided once and carried out by the module that owns the
money. Details: [docs/backend/modules/Part-21](../modules/Part-21/README.md).
