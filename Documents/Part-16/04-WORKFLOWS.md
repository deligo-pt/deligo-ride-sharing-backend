# 04 – Workflows

## 1. Pricing configuration lifecycle

1. Admin with `admin:pricing-config:manage` creates a `DRAFT` version (`version = max(name)+1`).
2. Only `DRAFT` configs can be updated; each update writes `PricingHistory(UPDATED)` and an admin
   audit entry `pricing.config.updated` in the same transaction.
3. `POST .../activate` validates the configuration and submits a Maker-Checker request
   (`PRICING_CONFIG_ACTIVATION`). No status changes until a second authorized administrator approves.
4. Executor re-validates subject version/effective date inside the approval transaction:
   - Immediate effective date: supersedes live ACTIVE/SCHEDULED configs for the same scope
     (status `INACTIVE`, `effectiveUntil` capped), then activates the new config as `ACTIVE`.
   - Future effective date: marks the config `SCHEDULED`; the maintenance job activates it when due
     (or archives it if its effective period already ended).
   - Concurrent activation is serialized with row locks + a scope advisory lock + partial unique
     indexes (one ACTIVE and one SCHEDULED per scope).
5. `PricingHistory` and admin audit entries record creation, update, activation/deactivation.
6. Existing quotes/fares retain their original `pricingConfigId`, version and snapshot; they are
   never recalculated when configuration changes.

## 2. Estimated fare & FareQuote

1. Customer calls `POST /pricing/estimate` (active customer status required).
2. Backend validates coordinates, computes route via routing service (`getMultiStopRouteData`,
   including intermediate stops), records distance/duration + source.
3. Resolves the single applicable ACTIVE `PricingConfig` (most specific service area/vehicle/service
   match; ambiguous/missing fails closed), loads zone surcharges and configuration additional charges.
4. Calculates with the pure Decimal calculator in §14.2 order: base → distance → time → minimum fare
   → waiting → additional charges → surge (only if both global and config enabled) → discount →
   tax. Promo validation reuses `PromotionService.validatePromoCode`; invalid/unused/ineligible codes
   are not applied (existing promotion validation endpoint remains the explicit check).
5. Persists `FareQuote` with snapshot, breakdown, discount/tax snapshot, expiry
   (`pricing.quote.expiry_minutes`) and writes `fare.quote.created` to the platform outbox in the same
   transaction.
6. Quote expiry: maintenance job marks overdue `ACTIVE` quotes `EXPIRED`; reads/accepts lazily mark
   overdue quotes `EXPIRED`. Expired quotes remain readable for audit and cannot be accepted.
7. Quote acceptance: ownership by `CustomerProfile.id`, not expired, not consumed; `ACCEPTED` is
   idempotent until consumed. Ride creation consumes the quote atomically (row lock, conditional
   update, unique `Ride.fareQuoteId`), links it to the Ride and validates route/vehicle/amount match.

## 3. Final fare calculation

Triggered by Part 13 inside the completion transaction after the authorized status transition;
also consumed as an idempotent safety net from the platform `ride.completed` event.

1. **Lookup existing `RideFare` first** (`rideId` unique); if present return it without resolving new
   inputs or recalculating with newer configuration.
2. Load authoritative Ride, pricing config from the accepted quote (preserving the accepted version)
   or the applicable active config if no quote exists.
3. Resolve final distance from Part 15 `LocationTripDataService.getVerifiedTripData`:
   - Validated GPS history (accuracy filter, ordering, gap split, jump/speed checks, coverage and
     risk signals) → `VERIFIED_TRACKING`.
   - Otherwise configured fallback (`ROUTING` recomputes pickup→stops→dropoff distance, source
     `ROUTING_FALLBACK`) or `MANUAL_REVIEW` (throws review-required and records
     `FareCalculationIssue(NEEDS_REVIEW)`).
   - Driver-submitted distance/duration are validated only as bounded hints; they can never become
     the authoritative distance/duration.
4. Resolve duration from `Ride.startedAt → completedAt` (server UTC timestamps); validate existence,
   order, caps and estimate deviation.
5. Resolve waiting time from `arrivedAt → startedAt` and/or bounded completion evidence; waiting is
   separate from time fare (no double charge) and persisted in `FareWaitingCharge` with period,
   free/billable minutes, rate and amount.
6. Additional charges: configured config charges, zone surcharges stored on the Ride, bounded toll
   pass-through. Discount from the accepted quote/ride promo snapshot; no second redemption occurs
   (PromoUsage updated idempotently). Surge uses the accepted quote's disclosed multiplier only; no
   surge is introduced after completion when no quote disclosed it.
7. Calculate breakdown with `calculateFare`, store immutable `RideFare` + full `pricingSnapshot`
   (configuration, inputs, sources, trip quality/references, applied components, tax snapshot,
   calculation version/time, breakdown), update Ride compatibility columns, enqueue
   `fare.final.calculated` outbox event with `paymentIdempotencyReference = fare.final:{rideId}` in
   the same transaction. No payment/wallet/earnings/settlement rows are created.
8. Failure: transaction rolls back for retryable completion; the completion path records a
   `FareCalculationIssue` outside the rolled-back transaction (FAILED or NEEDS_REVIEW), and the
   recovery/event path does the same. Never silently produces an arbitrary fare.

## 4. Fare adjustments

1. Admin with `admin:fare-adjustment:create` (step-up `FINANCIAL_ADJUSTMENT`) submits adjustment.
2. Validate reason, non-zero 2-decimal amount, Ride + final `RideFare` existence, and idempotency
   key reuse (same request replays existing result; different payload rejected).
3. Row-lock `ride_fares`, compute `adjustedAmount = currentApprovedAdjustedAmount + adjustmentAmount`;
   reject negative payable. Create immutable `FareAdjustment`; original `RideFare` unchanged.
4. Write admin audit `pricing.fare.adjusted` and outbox `fare.adjusted` in the same transaction.
5. Post-payment treatment is delegated to Payment Management/Refund modules via the event/reference;
   Part 16 never mutates `Payment` rows.

## 5. Background jobs (`pricing-maintenance`)

- Quote expiry (`expireActiveQuotes`).
- Scheduled configuration activation (`activateDueScheduledConfigs`).
- Fare calculation recovery: COMPLETED rides without `RideFare` (excluding NEEDS_REVIEW) retried
  idempotently; failures recorded for review.
- Adjustment event repair: creates missing `fare.adjusted` outbox events idempotently.
- Reconciliation: detects payment amount mismatches and missing `fare.final.calculated` /
  `fare.adjusted` events, creating `FareReconciliationIssue` rows + warnings/metrics.
