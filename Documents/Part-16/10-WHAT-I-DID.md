# 10 – What I Did

## Delivered

- Added Part 16 Prisma models/enums and migrations: `PricingConfig`,
  `PricingConfigAdditionalCharge`, `FareQuote`, `RideFare`, `FareAdjustment`, `PricingHistory`,
  `FareWaitingCharge`, `FareCalculationIssue`, `FareReconciliationIssue`; linked quotes/fares to
  Ride, CustomerProfile and DriverProfile; added DB checks, scope partial unique indexes and
  immutability triggers.
- Reused the existing pricing engine by moving all formulas into the single authoritative
  `src/modules/pricing` calculator/service; `modules/ride/pricing.service.ts` is now a compatibility
  facade and no hardcoded service fee/tax constants remain.
- Implemented `Prisma.Decimal` money utilities, deterministic component rounding, calculation
  version `16.1`, full itemized `FareBreakdown` components and immutable pricing snapshots.
- Implemented versioned PricingConfig admin APIs with DRAFT-only edits, effective dates,
  Maker-Checker `PRICING_CONFIG_ACTIVATION`, step-up guarded Admin operations, audit entries,
  PricingHistory and scheduled activation maintenance.
- Implemented persisted FareQuote estimate/retrieval/acceptance endpoints, ownership by
  `CustomerProfile.id`, expiry job/lazy expiry, single consumption during Ride creation, and
  `fare.quote.created` outbox events. Legacy `/rides/estimate` and `estimatedFare` flows remain
  compatible and now persist/consume quotes.
- Implemented Part 15 verified trip-data provider (`LocationTripDataService`) and Part 16 final
  fare authority triggered by Part 13 completion, with lookup-first idempotency, Part 15 verified
  GPS distance, approved routing fallback/manual review, authoritative timestamps, waiting
  separation, additional charges, disclosed surge, PromotionService discount reuse, explicit tax
  policy, RideFare snapshot, `FareWaitingCharge` and `fare.final.calculated` event.
- Added `ride.completed` platform-event consumer as an idempotent final-fare safeguard/recovery.
- Added authorized fare adjustment APIs with immutable separate records, row-lock concurrency,
  idempotency, audit `pricing.fare.adjusted` and `fare.adjusted` events.
- Added role-scoped Ride fare read endpoints for customers, assigned drivers, operators, fleet
  managers and admins.
- Added pricing maintenance worker (quote expiry, scheduled config activation, fare recovery,
  adjustment event repair, reconciliation) and admin monitoring snapshot.
- Added `test:part16` regression suite and updated affected existing tests for the new calculation
  order/verified trip data; updated Postman collection/environment, Part 16 documents, workflow,
  and frontend implementation guide.

## Boundaries preserved

- Part 13 remains the Ride lifecycle/completion authority; Part 16 never changes Ride status and
  writes Ride fare columns only as a compatibility projection.
- Part 15 remains the GPS tracking authority; Part 16 consumes only its verified trip service and
  never trusts driver-submitted distance/duration as authoritative.
- Coupon & Offer Management keeps validation/eligibility; Part 16 reuses it and applies the result.
- Payment Management, Wallet, Driver Earnings and Operator Settlement are untouched; Part 16 only
  publishes fare events and exposes fare references/amounts.
- Tax/VAT is configuration-driven; the baseline migration stores legacy values as explicit
  configuration data pending business/accounting approval; no VAT assumption exists in code.
