# 01 – Database Schema

Prisma schema file: `prisma/schema/pricing.prisma`. Migration:
`prisma/migrations/20261217150000_part16_pricing`, followed by
`20261217160000_part16_pricing_config_scope_indexes` and
`20261217170000_part16_fare_adjustment_delete`.

## Enums

| Enum | Values |
|---|---|
| `PricingConfigStatus` | `DRAFT`, `ACTIVE`, `INACTIVE`, `SCHEDULED`, `ARCHIVED` |
| `FareQuoteStatus` | `ACTIVE`, `EXPIRED`, `ACCEPTED`, `CANCELLED` |
| `FareAdjustmentType` | `ADDITIONAL_CHARGE`, `DISCOUNT`, `REFUND_REQUESTED`, `MANUAL_CORRECTION`, `OTHER_APPROVED_ADJUSTMENT` |
| `FareAdjustmentApprovalStatus` | `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED` |
| `PricingHistoryAction` | `CREATED`, `UPDATED`, `ACTIVATED`, `DEACTIVATED`, `SCHEDULED`, `ARCHIVED` |
| `FareChargeType` | `BOOKING_FEE`, `AIRPORT_SURCHARGE`, `SPECIAL_SERVICE_FEE`, `ADDITIONAL_STOP`, `TOLL`, `ZONE_SURCHARGE`, `OTHER` |
| `FareCalculationMethod` | `FLAT`, `PER_KM`, `PER_MINUTE`, `PER_STOP`, `PERCENTAGE`, `PASS_THROUGH`, `MULTIPLIER` |
| `FareReviewStatus` | `PENDING`, `FAILED`, `NEEDS_REVIEW`, `RESOLVED` |

## Models

### PricingConfig (`pricing_configs`)

`id`, `name`, `version`, `serviceType?`, `vehicleCategory?` (`VehicleType`),
`serviceAreaId?` (→ `Zone.id`), `baseFare`, `pricePerKm`, `pricePerMinute`, `minimumFare`,
`waitingChargePerMinute`, `freeWaitingMinutes`, `bookingFee`, `surgeMultiplier`, `surgeEnabled`,
`surgeEligibleComponents[]`, `currency`, `taxPolicy?` (Json), `status`, `effectiveFrom`,
`effectiveUntil?`, `supersedesConfigId?`, `createdBy`, timestamps.

- Unique `(name, version)`.
- Partial unique indexes: one `ACTIVE` and one `SCHEDULED` configuration per
  `(serviceType, vehicleCategory, serviceAreaId)` scope (`NULLS NOT DISTINCT`).
- CHECK constraints: non-negative amounts/rates, `surgeMultiplier >= 1`,
  `effectiveUntil > effectiveFrom`.

### PricingConfigAdditionalCharge (`pricing_config_additional_charges`)

Child of `PricingConfig`: `chargeType`, `description`, `amount`, `calculationMethod`,
`applicability` (Json conditions), effective period, `currency`, `taxTreatment`,
`evidenceRequired`, `isActive`.

### FareQuote (`fare_quotes`)

`id`, `customerId` (→ `CustomerProfile.id`), `pricingConfigId`, `pricingConfigVersion`,
`serviceType`, `vehicleType`, `vehicleClass`, `pickup`, `destination`, `stopsSnapshot`,
`estimatedDistance`, `estimatedDuration`, `distanceSource`, `durationSource`,
`fareBreakdown` (Json), `pricingSnapshot` (Json), `estimatedFare`, `currency`,
`surgeMultiplier`, `discountSnapshot`, `taxSnapshot`, `status`, `expiresAt`, `acceptedAt`,
`cancelledAt`, `consumedAt`, timestamps. Indexes on `(customerId, status)`, `(status, expiresAt)`,
`pricingConfigId`.

### RideFare (`ride_fares`)

One row per Ride (`rideId` unique): `quoteId?`, `customerId`, `driverId?`, `operatorId?`,
`pricingConfigId`, `pricingConfigVersion`, `distance`, `duration`, `waitingDuration`,
`distanceSource`, `durationSource`, `fareBreakdown` (Json), `pricingSnapshot` (Json),
`subtotal`, `discountAmount`, `taxAmount`, `finalPayableAmount`, `currency`,
`calculationVersion`, `calculatedAt`, `createdAt`. Indexes on configuration, customer, driver,
operator and calculation time.

### FareAdjustment (`fare_adjustments`)

`rideId`, `rideFareId`, `adjustmentType`, `originalAmount`, `adjustmentAmount` (signed),
`adjustedAmount`, `currency`, `reason`, `actorId`, `approvalStatus`, `approvedById?`,
`evidenceReference?`, `paymentReference?`, `idempotencyKey?` (unique), timestamps.

### PricingHistory (`pricing_history`)

Append-only configuration history: `pricingConfigId`, `version`, `action`,
`beforeSnapshot?`, `afterSnapshot?`, `changedByUserId?`, `reason?`, `createdAt`.

### FareWaitingCharge (`fare_waiting_charges`)

Preserves waiting periods: `rideId`, `rideFareId?`, `startTimestamp`, `endTimestamp`,
`billableDurationMinutes`, `freeWaitingMinutes`, `appliedRate`, `calculatedAmount`, `currency`,
`source`, `verified`; unique `(rideId, startTimestamp, endTimestamp, source)`.

### FareCalculationIssue (`fare_calculation_issues`)

One row per Ride (`rideId` unique): `status`, `errorCode`, `errorMessage`, `attempts`, `details`,
`lastAttemptAt`, `resolvedAt?`.

### FareReconciliationIssue (`fare_reconciliation_issues`)

`rideId`, `rideFareId?`, `issueType`, `details`, `resolved`, timestamps.

## Existing model changes

- `Ride`: `fareQuoteId String? @unique` relation plus `rideFare`, `fareAdjustments`,
  `waitingCharges`. Existing `estimatedFare`, `finalFare`, `finalFareBreakdown`, `distanceKm`,
  `durationMinutes`, `promoDiscount` remain as compatibility projections.
- `CustomerProfile`: `fareQuotes`, `rideFares` relations.
- `DriverProfile`: `rideFares` relation.
- `Zone`: `pricingConfigs` service-area relation.
- Partial unique index `promo_usages_ride_promo_unique_idx` on `(rideId, promoCodeId)` where
  `rideId` is not null for discount redemption idempotency.

## Database guarantees

- `ride_fares` rows reject any UPDATE (immutable); deletes are allowed only by Ride cascade.
- `fare_quotes` reject changes to calculation/snapshot/expiry fields; lifecycle changes
  (`status`, `acceptedAt`, `consumedAt`, `cancelledAt`) are allowed.
- `fare_adjustments` reject changes to financial/identity fields; original fare rows are never
  touched.
- `pricing_history` rejects UPDATE and DELETE.
- Baseline migration converts existing `pricing_rules` rows into explicit version-1 `PricingConfig`
  records (currency EUR, booking fee and tax policy stored as configuration data, not code).
