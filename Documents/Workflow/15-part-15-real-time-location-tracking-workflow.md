# 15 - Part 15 Real-Time Location Tracking Workflow

## Purpose

End-to-end workflow from a Driver going online through live Customer tracking, geofence
verification, stale/offline handling and background recovery.

## 1. Driver online & ingestion

1. Part 14 validates Driver account/eligibility/availability (`isAvailable`, Part 14 availability
   key).
2. Driver app starts sending GPS payloads (configurable state intervals exposed by
   `GET /driver/location/status`) to `POST /driver/location` or Socket.IO
   `driver:location:update`.
3. BOTH transports call `LocationIngestionService.ingestForProfile`:
   - authenticated Driver account/authorization (online or active Ride; required active-Ride
     tracking cannot be disabled);
   - strict payload validation (coordinates, accuracy, speed, heading, timestamp age/future skew);
   - suspicious movement checks create `LocationRiskSignal` + `driver.location.suspicious`;
   - advisory lock + ordering guard rejects duplicate/stale/out-of-order/sequence-conflicting
     updates so the latest valid location is never replaced by older data;
   - `DriverLocationState` upsert + `DriverProfile.currentLatitude/currentLongitude` sync;
   - Redis `driver:location:{driverId}` + `driver:location:meta:{driverId}` atomic write with TTL;
   - history strategy/dedupe + retry queue on write failure;
   - Part 14 integration updates `dispatch:drivers:geo`/heartbeat only when online;
   - active Ride session/broadcast and geofence evaluation;
   - `location.updated` platform outbox event (IDs/codes only).

## 2. Latest location Redis keys

- `driver:location:{driverId}` — latest validated payload (lat/lng + spec fields + compatibility
  lat/lng/updatedAt), TTL configurable.
- `driver:location:meta:{driverId}` — freshness/status/sequence/ride metadata.
- `ride:tracking:{rideId}` — active tracking session cache.
- `ride:tracking:participants:{rideId}` — authorized participants (`customer:{id}`, `driver:{id}`).
- `ride:tracking:location:{rideId}` — latest Ride-scoped tracking snapshot.
- Part 14 keys unchanged: `dispatch:drivers:geo`, `dispatch:driver:heartbeat:{driverId}`,
  `dispatch:driver:available:{driverId}` (Part 14 only), `driver:active-ride:{driverId}`.

## 3. Customer live tracking

1. Part 13 assigns Driver / starts Ride and emits platform events (`ride.driver.assigned`,
   `ride.started`, etc.) mirrored to `outbox_events`.
2. Part 15 subscribers create/refresh `RideTrackingSession` and Redis session keys. Lazy
   `ensureActiveSessionForRide` also runs on socket join/HTTP read/broadcast.
3. Customer app calls `GET /rides/:rideId/tracking` (initial snapshot) or connects Socket.IO and
   emits `ride:tracking:join` (`{ rideId }`).
4. Server verifies Customer ownership, assigned Driver, tracking-enabled Ride status and active
   session; joins `ride:{rideId}` and emits `ride:tracking:status` + initial
   `ride:tracking:location` (`initial:true`), including stale/fresh flags.
5. Each accepted Driver update broadcasts `ride:tracking:location` to the authorized `ride:{rideId}`
   room and permitted operator rooms. The `customer` room is not used for live coordinates, so a
   Customer must successfully join before receiving live updates.
6. Customer `ride:tracking:leave` leaves the room and stops live broadcasts to that socket.

## 4. Reassignment / completion / cancellation

- `ride.driver.reassigned`: previous ACTIVE session is revoked, Redis ride keys removed, sockets
  removed from `ride:{rideId}`, `ride.tracking.revoked`/`driver.tracking.stopped` emitted; new
  session created for current assignment. Lazy revalidation on the next read/update guarantees old
  Customer never receives later GPS updates even if event delivery is delayed.
- `ride.completed`: session closed `COMPLETED`, room access revoked, `ride.tracking.completed`
  emitted; tracking stops.
- `ride.cancelled` / `no_driver_found` / `expired`: session closed/revoked,
  `ride.tracking.revoked` emitted; cleanup Redis keys.

## 5. Geofence verification with Part 13

1. Driver calls Part 13 arrival endpoint.
2. Part 13 calls `LocationGeofenceService.verifyPickupArrival`.
3. Part 15 validates pickup coordinates, reads latest `DriverLocationState`, checks freshness and
   accuracy, calculates Haversine distance, compares with `location.arrival.distance_meters`, returns
   `{ verified, distanceMeters, radiusMeters, locationFresh, accuracyAccepted, verifiedAt }`.
4. Part 13 decides whether to perform `DRIVER_ARRIVED` transition/history/event; Part 15 never
   changes Ride status.
5. A legacy arrival `{lat,lng}` body is used as fallback only if no validated state exists; once a
   state exists, stale/inaccurate state cannot be bypassed.

## 6. Offline, stale and recovery

- Driver goes offline (Part 14 availability/account/eligibility event): no active Ride -> latest state marked STALE and
  cache marked stale; GEO/heartbeat removed by Part 14/15 integration. Active Ride -> tracking continues
  with fresh state, but GEO presence is removed and not re-indexed while offline. Offline GPS updates are rejected with `LOCATION_DRIVER_OFFLINE` when there is no active Ride.
- `location-maintenance` job:
  1. marks expired fresh states STALE, emits `driver.location.stale`, calls Part 14 stale
     integration (GEO/heartbeat removal);
  2. cleans terminal/mismatched tracking sessions and orphan Redis ride keys;
  3. reconciles latest cache/meta and active tracking Redis state from PostgreSQL with remaining TTL
     (never extends freshness; missing meta is fail-closed); reconciles Part 14 GEO presence for
     online Drivers only;
  4. runs history retention cleanup even when Redis is unavailable.
- Redis failure: ingestion persists authoritative state/history where configured but reports
  `cacheUpdated:false` (never claims cache success), skips GEO/broadcast-safe freshness extension;
  reconciliation repairs cache after recovery.
- Backend restart: durable state/sessions/history persist; outbox worker registers subscribers;
  Socket.IO clients reconnect and revalidate joins; scheduled maintenance reconciles Redis.

## 7. Access and audit flow

- Operator/Fleet Manager current location access: operator scope middleware (approved Operator,
  active Fleet Manager membership, `DRIVER_VIEW`) → active association check → response projection →
  `AuditLog` entry (no coordinates).
- Admin access: `adminRoute(permission)` → permission registry/step-up → query → `AdminAuditService`
  event (`location.driver.viewed`, `location.driver.history.viewed`,
  `location.monitoring.viewed`, geofence events), no coordinates in audit summaries.
- Customer tracking joins/revocations are logged/audited via platform logs/events without raw
  coordinates.
