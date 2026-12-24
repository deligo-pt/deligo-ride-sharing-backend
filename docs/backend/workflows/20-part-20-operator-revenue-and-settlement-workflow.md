# Part 20 — Operator Revenue & Settlement Workflow

```mermaid
flowchart TD
  A[ride.completed / fare.final.calculated / earning.created] --> B{Fare, payment, association, agreement found?}
  B -->|No| B1[(OperatorRevenueIssue)] --> B2[Maintenance job tries again]
  B2 --> B
  B -->|Yes| C[(One revenue per Ride, PENDING, snapshots)]
  C --> D{Payment collected?}
  D -->|No| C
  D -->|Yes| E[CONFIRMED]
  E --> F{Recognition = ON_CONFIRMATION?}
  F -->|Yes| G[(Journal Dr ride payment clearing / Cr operator payable)]
  F -->|No| F1[Recorded only, nothing owed]
  G --> H{Availability on and delay over?}
  H -->|Yes| I[AVAILABLE_FOR_SETTLEMENT]

  I --> J[Operator request, or a closed period]
  J --> K{Flags, status, agreement, account, holds, minimum, balance?}
  K -->|No| K1[4xx with code, or the period waits]
  K -->|Yes| L[(Settlement, amount reserved)]
  L --> M{Approved?}
  M -->|Rejected or cancelled| M1[Amount available again]
  M -->|Yes| N[APPROVED] --> O[Job checks again, PROCESSING, provider call]
  O -->|Something changed| L
  O -->|Success| P[(SUCCEEDED, journal Dr operator payable / Cr settlement clearing)]
  O -->|Confirmed failure| Q[FAILED, amount available again] -->|Retry| N
  O -->|Timeout or unclear| R[REQUIRES_REVIEW, amount stays reserved]
  R -->|Provider answers or webhook| P
  R -->|Provider answers or webhook| Q

  S[Refund or dispute] --> T{Rule on?}
  T -->|Yes| U[Proportional adjustment, or a debt when already settled]
  T -->|No| V[Revenue ON_HOLD until two administrators decide]
```

Agreements, hold releases, adjustments and settlements each need a second administrator. A hold never
changes what is owed. Cash Rides get no Operator revenue (prepaid-only).

Every flag is off by default: the backend then calculates and settles nothing. Details:
[docs/backend/modules/Part-20](../modules/Part-20/README.md).
