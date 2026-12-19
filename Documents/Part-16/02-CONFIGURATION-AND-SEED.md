# 02 – Configuration & Seed

## Environment defaults (`src/config/env.ts`, `src/config/index.ts`)

| Variable | Default | Meaning |
|---|---|---|
| `PRICING_QUOTE_EXPIRY_MINUTES` | `15` | FareQuote lifetime seed default |
| `PRICING_MAX_BILLABLE_DISTANCE_KM` | `1000` | Hard final distance cap |
| `PRICING_MAX_BILLABLE_DURATION_MINUTES` | `1440` | Hard final duration cap |
| `PRICING_SURGE_ENABLED` | `false` | Optional surge policy seed |
| `PRICING_SURGE_MAX_MULTIPLIER` | `3` | Largest permitted surge multiplier |
| `PRICING_MAINTENANCE_INTERVAL_SECONDS` | `60` | Pricing maintenance job interval |
| `PRICING_TRIP_DATA_MIN_ACCURACY_METERS` | `100` | GPS history accuracy filter |
| `PRICING_TRIP_DATA_MAX_GAP_SECONDS` | `120` | Largest accepted gap between GPS points |
| `PRICING_TRIP_DATA_MIN_COVERAGE_PERCENT` | `50` | Minimum coverage for verified tracking |

## Global Settings (`ConfigProvider`)

Runtime rules are read through `loadPricingConfig()` (`src/modules/pricing/pricing.config.ts`):

- `pricing.quote.expiry_minutes`
- `pricing.distance.max_billable_km`
- `pricing.distance.max_deviation_factor` (default 3)
- `pricing.distance.deviation_grace_km` (default 10)
- `pricing.distance.fallback_strategy` (`ROUTING` default, or `MANUAL_REVIEW`)
- `pricing.distance.max_average_speed_kmh` (default 240 km/h; final-distance/duration plausibility)
- `pricing.duration.max_billable_minutes`
- `pricing.duration.max_deviation_factor` (default 3)
- `pricing.duration.deviation_grace_minutes` (default 30)
- `pricing.waiting.max_minutes` (default 180)
- `pricing.tolls.max_amount` (default 200)
- `pricing.surge.enabled` (default false, approval-governed)
- `pricing.surge.max_multiplier` (default 3)
- `pricing.maintenance.interval_seconds`
- `pricing.recovery.enabled` (default true)
- `pricing.reconciliation.enabled` (default true)
- `location.trip_data.min_accuracy_meters`
- `location.trip_data.max_gap_seconds`
- `location.trip_data.min_coverage_percent`

## Seed / migration baseline

`prisma/seed.dev.ts` seeds legacy `PricingRule` rows for compatibility plus a version-1
`PricingConfig` per vehicle type (`baseline-hatchback`, `baseline-micro`, `baseline-sedan`,
`baseline-suv`, `baseline-motorcycle`, `baseline-pickuptruck`) with:
- currency `EUR`, status `ACTIVE`, `effectiveFrom = now`, `createdBy = SYSTEM`;
- existing base/per-km/per-minute rates from `PricingRule`;
- booking fee `0.50` and tax policy `EXCLUSIVE 5%` labelled `LEGACY_BASELINE_PENDING_APPROVAL`
  as explicit configuration data (business/accounting confirmation pending; never hardcoded in code);
- minimum fare 0, waiting rate 0, free waiting 0, surge disabled.

The migration performs the same baseline backfill for deployments with existing `pricing_rules`.
All future pricing changes must use the versioned Admin pricing APIs; do not write code defaults.
