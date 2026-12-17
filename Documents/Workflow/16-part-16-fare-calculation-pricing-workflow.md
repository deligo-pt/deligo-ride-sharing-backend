# Part 16 – Fare Calculation & Pricing Workflow

```mermaid
flowchart TD
  A[Admin creates DRAFT PricingConfig] --> B[Admin requests activation]
  B --> C[Maker-Checker PRICING_CONFIG_ACTIVATION]
  C -->|Approved immediate| D[ACTIVE config; supersede prior live config]
  C -->|Approved future| E[SCHEDULED config]
  E -->|Maintenance job due| D
  D --> F[Customer POST /pricing/estimate]
  F --> G[Backend computes route + applies config breakdown]
  G --> H[(FareQuote + snapshot + fare.quote.created)]
  H --> I[Customer GET/accept quote]
  I --> J[Ride creation with quoteId / estimatedFare]
  J --> K[Consume quote atomically + link Ride.fareQuoteId]
  K --> L[Part 13 Ride lifecycle]
  L --> M[Part 13 validates completion + transitions COMPLETED]
  M --> N[Part 16 final fare in same transaction]
  N --> O{Existing RideFare?}
  O -->|Yes| P[Return existing fare]
  O -->|No| Q[Resolve Part 15 verified trip data or approved fallback]
  Q --> R[Calculate breakdown + immutable snapshot]
  R --> S[(RideFare + FareWaitingCharge + fare.final.calculated)]
  S --> T[Payment Management / Earnings / Settlement consume events]
  T --> U[Admin authorized FareAdjustment]
  U --> V[(Separate FareAdjustment + audit + fare.adjusted)]
  V --> W[Payment Management handles post-payment effect]
```

## Final fare adoption by other modules

- `fare.final.calculated` payload: `rideId`, `rideFareId`, `fareCalculationReference`,
  `customerId` (`CustomerProfile.id`), `driverId`, `operatorId`, `pricingConfigId`,
  `pricingConfigVersion`, `pricingSnapshotReference`, `breakdownReference`,
  `paymentIdempotencyReference` (`fare.final:{rideId}`), `distanceKm`, `durationMinutes`,
  `waitingDurationMinutes`, `subtotal`, `discountAmount`, `taxAmount`, `finalPayableAmount`,
  `currency`, `calculationVersion`, `calculatedAt`.
- `fare.adjusted` payload: `adjustmentId`, `rideId`, `rideFareId`, `adjustmentType`,
  `originalAmount`, `adjustmentAmount`, `adjustedAmount`, `currency`, `approvalStatus`, `actorId`,
  `paymentReference`, `idempotencyKey`.
- Consumers must de-duplicate on outbox `eventId` and must not recalculate the fare.
