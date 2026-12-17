# 02 - Configuration & Seed

Runtime location rules are read through **ConfigProvider** (Part 25 Global Settings). Environment
variables seed the initial `system_settings` rows; after seeding the database value is authoritative.
`location.arrival.distance_meters` already existed and is now consumed by Part 15 (and delegated to
Part 15 by Part 13).

## Global Settings keys (`src/modules/settings/setting.definitions.ts`)

| Key | Type | Default | Purpose |
|---|---|---|---|
| `location.update.intervals_seconds` | JSON map | `OFFLINE=0, ONLINE=8, RESERVED=4, DRIVER_ASSIGNED=4, DRIVER_ARRIVING=3, DRIVER_ARRIVED=3, IN_PROGRESS=3` | Suggested client update interval per Driver/Ride state (§6.1, §6.3). |
| `location.cache.ttl_seconds` | INTEGER (5–3600) | `120` | Latest location Redis cache/meta TTL (§8.4). |
| `location.accuracy.max_meters` | INTEGER (1–5000) | `50` | Maximum accepted GPS accuracy; larger values are rejected (§14.1). |
| `location.update.max_age_seconds` | INTEGER (5–3600) | `120` | Max device timestamp age and server freshness window (§14.1). |
| `location.arrival.distance_meters` | INTEGER (10–50000) | seed from `RIDE_DRIVER_ARRIVAL_RADIUS_KM` (200) | Pickup-arrival verification radius (§13). |
| `location.validation.max_speed_kmh` | INTEGER (50–1000) | `240` | Physically plausible reported speed cap. |
| `location.suspicion.enabled` | BOOLEAN | `true` | Enable suspicious movement risk signals. |
| `location.suspicion.max_speed_kmh` | INTEGER (50–1000) | `180` | Implied speed treated as suspicious (flag, not auto-fraud). |
| `location.suspicion.max_jump_meters` | INTEGER | `2000` | Single-update distance jump treated as suspicious. |
| `location.history.storage_strategy` | ENUM | `SAMPLED` | `ALL_VALID`, `SAMPLED`, `RIDE_ONLY`, `OFF` (§12.2). |
| `location.history.sample_interval_seconds` | INTEGER (1–3600) | `10` | Minimum interval between sampled history records. |

`location.*` tunables are configured in `SETTING_DEFINITIONS`; use `ConfigProvider` only, never
hardcode values.

## Environment defaults (`src/config/env.ts` / `.env.example`)

| Env | Default |
|---|---|
| `LOCATION_UPDATE_INTERVAL_ONLINE_SECONDS` | 8 |
| `LOCATION_UPDATE_INTERVAL_RESERVED_SECONDS` | 4 |
| `LOCATION_UPDATE_INTERVAL_ASSIGNED_SECONDS` | 4 |
| `LOCATION_UPDATE_INTERVAL_ARRIVING_SECONDS` | 3 |
| `LOCATION_UPDATE_INTERVAL_ARRIVED_SECONDS` | 3 |
| `LOCATION_UPDATE_INTERVAL_IN_PROGRESS_SECONDS` | 3 |
| `LOCATION_CACHE_TTL_SECONDS` | 120 |
| `LOCATION_ACCURACY_MAX_METERS` | 50 |
| `LOCATION_UPDATE_MAX_AGE_SECONDS` | 120 |
| `LOCATION_MAX_SPEED_KMH` | 240 |
| `LOCATION_SUSPICION_ENABLED` | true |
| `LOCATION_SUSPICION_MAX_SPEED_KMH` | 180 |
| `LOCATION_SUSPICION_MAX_JUMP_METERS` | 2000 |
| `LOCATION_HISTORY_STORAGE_STRATEGY` | SAMPLED |
| `LOCATION_HISTORY_SAMPLE_INTERVAL_SECONDS` | 10 |
| `LOCATION_HISTORY_RETENTION_DAYS` | 30 |
| `LOCATION_HISTORY_CLEANUP_BATCH_SIZE` | 1000 |
| `LOCATION_MAINTENANCE_INTERVAL_SECONDS` | 30 |

Redis GEO availability/freshness remains governed by Part 14's
`dispatch.driver.location_freshness_seconds`; Part 15's cache TTL/freshness defaults align with it
(120s).

## Retention boundary

Part 25 §1.4 and Part 27 assign location-history retention to `DataRetentionPolicy`, not a global
setting. Until Part 27 exists, retention cleanup uses `LOCATION_HISTORY_RETENTION_DAYS` through
`locationMaintenanceConfig` (`src/modules/location/location.config.ts`); this is the explicit seam to
replace with the Part 27 policy when implemented.

## Pending business decisions (§21) and proposed defaults

These remain configurable and should be formally approved before production tuning:

- GPS update intervals per state (above values are within the suggested ranges).
- Maximum location age (`120s`), accuracy threshold (`50m`), cache TTL (`120s`).
- History storage strategy (`SAMPLED` by default) and retention duration (`30` days).
- Whether location history is online-only or Ride-only (`RIDE_ONLY` option exists).
- Operator monitoring/all Drivers and exact Fleet Manager location permission (currently reuses
  `DRIVER_VIEW` for current locations; no Fleet Manager history endpoint).
- Customer tracking statuses after pickup arrival (currently active assigned/in-progress states).
- Geofence radius (`location.arrival.distance_meters`) and whether automatic arrival detection is
  enabled (it is not: Part 13 controls the final transition).
- GPS spoofing flags (on by default as risk signals; never automatic fraud decision).
- Redis outage fallback (fail-safe: persisted state remains authoritative, cache failure reported,
  no freshness extension, reconciliation on recovery).
- Socket.IO adapter: existing `@socket.io/redis-adapter` (`src/sockets/socket.redis.ts`).
- Events permanently stored: low-frequency lifecycle/risk/geofence/stale events through platform
  outbox; `location.updated` identifier-only; high-frequency GPS history follows storage strategy.
