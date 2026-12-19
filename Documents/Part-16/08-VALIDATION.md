# 08 – Validation

## Pricing configuration (Zod + service rules)

- Required: `name` (1..120), `baseFare`, `pricePerKm`, `pricePerMinute`, `minimumFare`,
  `waitingChargePerMinute`, `freeWaitingMinutes` (integer 0..1440), `effectiveFrom`, `reason`
  (3..500).
- Monetary values finite and `>= 0`; `surgeMultiplier` 1..10; `freeWaitingMinutes` integer;
  `surgeEnabled=true` requires non-empty `surgeEligibleComponents` and multiplier not above the
  configured `pricing.surge.max_multiplier`.
- `vehicleCategory` must be a valid `VehicleType`; `serviceAreaId` UUID; `serviceType` string;
  `currency` a 3-letter ISO code; all additional charges must use the config currency.
- `effectiveUntil` and additional-charge effective periods require end strictly after start.
- `taxPolicy` optional/nullable: `{ mode: EXCLUSIVE|INCLUSIVE, rate: number|string 0..1,
  label?, taxableComponents?[] }`; no code default tax assumption.
- Additional charge `calculationMethod` supports `FLAT`, `PER_STOP`, `PER_KM`, `PER_MINUTE` and
  `PASS_THROUGH`; unsupported methods are rejected at validation.
- Only `DRAFT` configs are editable; active/scheduled edits rejected 409.
- Activation effective time must be after the effective time of the live configuration it replaces.

## Estimate / FareQuote

- Pickup/destination coordinates within WGS84 bounds, distinct, stops (max 5) bounded; invalid route
  gives `FARE_QUOTE_INVALID_LOCATION`.
- `serviceAreaId` UUID; promo code normalized uppercase.
- Applicable active config must resolve exactly (fail closed); currency from config.
- Route provider unavailable → 503 `FARE_QUOTE_ROUTE_UNAVAILABLE`.
- Quote acceptance validates owner (`CustomerProfile.id`), status, expiry and single consumption.

## Completion hints (Part 13 adapter)

Driver-submitted `actualDistanceKm`/`finalDistanceKm`, `actualDurationMinutes`/`finalDurationMinutes`,
`tolls`, `waitingTimeMinutes` are validated as hints only:
- distance finite, positive, `<= pricing.distance.max_billable_km`, within
  `max(estimatedDistance * deviationFactor, estimatedDistance + deviationGraceKm)`;
- duration finite, positive, `<= pricing.duration.max_billable_minutes`, within estimate deviation;
- tolls in `0..pricing.tolls.max_amount`; waiting in `0..pricing.waiting.max_minutes`.
- Part 13 endpoint maps these errors to `RIDE_FINAL_TELEMETRY_INVALID` 400.

## Final fare resolution

- Duration: `startedAt` and `completedAt` must exist, completion must be strictly after start,
  duration `ceil` minutes non-negative within max and estimate deviation.
- Distance/duration plausibility: for Rides of at least one minute, average implied speed cannot
  exceed `pricing.distance.max_average_speed_kmh` (default 240 km/h).
- Distance: Part 15 `LocationTripDataService` only:
  - validates point accuracy ≤ `location.trip_data.min_accuracy_meters`, timestamps inside
    Ride window, skips gaps > `max_gap_seconds`, rejects suspicious jumps (> `max_jump_meters`) and
    implausible speed (> `location.suspicion.max_speed_kmh`), tracks risk signals;
  - verified only with ≥2 valid points, positive distance, coverage ≥
    `min_coverage_percent` and no risk flags;
  - fallback strategy `ROUTING` recomputes backend route distance; `MANUAL_REVIEW` records
    `NEEDS_REVIEW`; driver values are never authoritative.
- Waiting: separate from time; `billableWaiting = max(0, totalWaiting - freeWaitingMinutes)`;
  unique waiting record per `(rideId, startTimestamp, endTimestamp, source)`.
- Evidence: verification method, location-history reference, tracking quality, completeness and
  risk flags are stored in `RideFare.pricingSnapshot`.

## Fare adjustment

- `adjustmentType` must be a `FareAdjustmentType`.
- `adjustmentAmount` finite, non-zero, max 2 decimal places; signed (positive increases payable,
  negative reduces).
- `reason` trimmed 3..500 chars; rejected if Admin audit finds personal data.
- Adjusted payable cannot become negative or exceed numeric range; Ride and `RideFare` must exist.
- Idempotency key max length 128; replay only for identical ride/type/amount.
