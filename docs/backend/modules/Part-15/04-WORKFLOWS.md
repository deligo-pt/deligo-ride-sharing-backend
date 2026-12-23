# 04 - Workflows

## GPS ingestion (`location.ingestion.service.ts`)

`POST /driver/location`, `driver:location:update`, `PATCH /rides/location` and legacy
`driver_location_update` all enter `LocationIngestionService`:

1. Resolve authenticated DriverProfile (`DriverProfile.id` is the `driverId`).
2. Validate account usable, not deleted, sharing preference, online/active-Ride authorization.
3. Parse/validate payload (§5.1): coordinates ranges, finite values, valid ISO timestamp, timestamp
   age/future skew, accuracy threshold, heading/speed ranges.
4. Detect suspicious patterns (large jump, implied impossible speed, repeated identical coordinates
   with claimed movement, timestamp anomaly, repeated poor accuracy) → risk signals
   (`LocationRiskSignal` + `driver.location.suspicious` event); never automatic fraud verdict.
5. Serialize per-Driver latest update with a PostgreSQL advisory lock and ordering/duplicate guard
   (`DriverLocationState`). Duplicate/out-of-order/sequence-conflict updates are rejected and never
   overwrite the latest accepted location.
6. Persist `DriverLocationState` and keep `DriverProfile.currentLatitude/currentLongitude` in sync.
7. Write Redis `driver:location:{driverId}` + `driver:location:meta:{driverId}` with TTL and an
   atomic Lua compare-and-set (older data cannot overwrite newer). Redis failure is reported as
   `cacheUpdated:false`; freshness is not falsely extended.
8. Call `DispatchLocationIntegration.onValidatedDriverLocation` → Part 14 updates
   `dispatch:drivers:geo`/heartbeat only for online Drivers (never availability flag).
9. Enqueue/persist history according to configured strategy (dedupe key, retry queue on failure).
10. Ensure Ride tracking session and broadcast `ride:tracking:location` to authorized rooms.
11. Evaluate configured geofences (`location.geofence.entered/exited`); never change Ride status.
12. Publish `location.updated` (IDs/codes only) and return accepted result.

## Location freshness and stale detection

- Freshness is computed from server `receivedAt` and `location.update.max_age_seconds`; an expired
  Redis TTL/meta or database freshness flag is never treated as current.
- `runLocationMaintenance` marks expired `DriverLocationState` rows `STALE`, emits
  `driver.location.stale`, asks Part 14 to remove GEO/heartbeat presence, marks Redis meta stale and
  updates monitoring metrics.
- Driver going offline via Part 14: `driver.availability.changed` (and Driver account/eligibility
  changes that make the Driver unavailable) marks the latest state stale, invalidates cache and
  removes Part 14 GEO/heartbeat presence only when no active Ride; an active Ride continues
  required tracking and its GEO presence is still removed (never re-indexed while offline).

## Part 14 integration (`dispatch.location.integration.ts`)

Part 14 owns `dispatch:drivers:geo`, `dispatch:driver:heartbeat:*` and availability. Part 15 calls:

- `onValidatedDriverLocation` — upsert GEO/heartbeat for online Drivers; strict offline active-Ride
  tracking skips this so it continues without dispatch re-indexing. The legacy Part 13
  `PATCH /rides/location` alias retains its discovery contract without marking the Driver available.
- `onDriverLocationStale` — remove GEO member + heartbeat; stale Drivers cannot be matched.
- `reconcileOnlinePresence` — rebuild GEO from persisted state with remaining freshness TTL.
- `clearDriverGeoPresence` / existing dispatch offline cleanup.

No second GEO index or availability state is created by Part 15.

## Customer live Ride tracking (`location.tracking.service.ts`)

- `ride.driver.assigned` / `ride.driver.reassigned` / `ride.started` / `ride.completed` /
  `ride.cancelled` / `ride.no_driver_found` / `ride.expired` platform events are subscribed by
  `registerDomainEventSubscribers` (existing outbox relay worker).
- A durable `RideTrackingSession` is created/activated for tracking-enabled statuses, mirrored to
  Redis `ride:tracking:{rideId}` + `ride:tracking:participants:{rideId}`.
- Reassignment revokes the previous ACTIVE session, cleans Redis, removes sockets from the tracking
  room and emits `ride.tracking.revoked`; a new session is created for the current assignment.
- Completion closes with `COMPLETED` (`ride.tracking.completed`); cancellation/no-driver/expired
  closes/revokes and emits `ride.tracking.revoked`.
- Lazy reconciliation on join/read/broadcast re-reads authoritative Ride assignment/status, so a
  delayed event can never send a previous Customer new Driver updates.
- Customer join validates ownership, assigned Driver, tracking-enabled status and active session;
  sends initial `ride:tracking:status` + `ride:tracking:location` snapshot (with stale flag) and
  live updates to the authorized `ride:{rideId}` room (and authorized operator rooms). The
  `customer:{customerId}` room is not used for live coordinates, so a Customer receives live
  location only after a successful join and `ride:tracking:leave` stops those broadcasts.
- Completion/cancellation removes room access and rejects later joins; HTTP returns terminal
  `available:false`/ended status with `location`, `lastKnownLocation` and `lastUpdatedAt` all null.
- Session creation/revocation emits `driver:tracking:started`/`driver:tracking:stopped` to the
  Driver room, including on reassignment (old Driver stopped, new Driver started).

## Geofence and pickup-arrival verification (`location.geofence.service.ts`)

- Validated location updates are checked against active `Geofence` records; transitions emit
  `location.geofence.entered` / `location.geofence.exited`.
- `verifyPickupArrival` checks pickup coordinates, retrieves latest validated Driver state, verifies
  freshness and accuracy, computes Haversine distance server-side and compares with
  `location.arrival.distance_meters`; returns exactly
  `{ verified, distanceMeters, radiusMeters, locationFresh, accuracyAccepted, verifiedAt }`.
- Stale, inaccurate or unavailable locations return `verified:false`.
- Part 13 `markDriverArrived` calls this service and decides whether to apply the final transition;
  Part 15 never writes Ride status. A submitted legacy `{lat,lng}` is only a fallback when no
  validated state exists and never bypasses freshness/accuracy once a state exists.

## History and retention

- `LocationHistoryService` enforces ALL_VALID / SAMPLED / RIDE_ONLY / OFF, computes a unique dedupe
  key, inserts append-only rows, and enqueues failed writes to `location-history` BullMQ retry worker.
- Retention cleanup deletes expired records in bounded batches via `cleanupExpired` using the
  Part 27 retention seam (`locationMaintenanceConfig.historyRetentionDays`).

## Background jobs and recovery

`location-maintenance` worker (BullMQ scheduler, interval config) runs:

1. stale detection + Part 14 stale notification + outbox event;
2. tracking session cleanup / revocation / Redis cleanup;
3. Redis reconciliation: detects Redis availability, rebuilds missing/mismatched latest cache/meta
   from authoritative `DriverLocationState` with remaining TTL (never extends freshness; missing
   meta is fail-closed), rebuilds active tracking session cache, removes orphan ride tracking keys,
   reconciles Part 14 GEO presence only for online Drivers;
4. history retention cleanup (independent of Redis availability).

After Redis outage/restart or backend restart, persisted `DriverLocationState`,
`RideTrackingSession` and history allow reconciliation; Socket.IO clients reconnect and revalidate
authorization on join.
