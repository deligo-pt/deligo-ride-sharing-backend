# Part 15 - Real-Time Location Tracking (Frontend Integration Guide)

This guide covers the Driver, Customer, Operator, Fleet Manager and Admin frontends integrating
Part 15. Base path: `/api/v1`. All HTTP routes require `Authorization: Bearer <accessToken>`.
Socket.IO connections use the same access token in the handshake.

## 1. What each portal calls

| Portal | HTTP | Socket.IO |
|---|---|---|
| Driver app | `POST /driver/location`, `GET /driver/location/current`, `GET /driver/location/status`, `PATCH /driver/location/tracking` | emit `driver:location:update`; listen `driver:location:updated`, `driver:location:error`, `driver:location:status`, `driver:tracking:started`, `driver:tracking:stopped` |
| Customer app | `GET /rides/:rideId/tracking`, `GET /rides/:rideId/tracking/status` | emit `ride:tracking:join` / `ride:tracking:leave`; listen `ride:tracking:location`, `ride:tracking:status` |
| Operator panel | `GET /operator/drivers/locations`, `GET /operator/drivers/:driverId/location` | optional `operator:{operatorId}` room updates (server-joined for authorized Operator) |
| Fleet Manager | `GET /fleet-manager/drivers/locations`, `GET /fleet-manager/drivers/:driverId/location` | same operator room if active membership + `DRIVER_VIEW`; multi-operator requires `X-Operator-Id` |
| Admin panel | `GET /admin/drivers/locations`, `GET /admin/drivers/:driverId/location/history`, `GET /admin/location/monitoring`, geofence config routes | monitoring dashboards via HTTP |

## 2. Driver GPS submission

Recommended payload (§5.1):

```json
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "accuracy": 10,
  "altitude": 25,
  "heading": 180,
  "speed": 35,
  "timestamp": "2026-12-01T12:00:00.000Z",
  "sequence": 125,
  "deviceId": "optional-device-id",
  "sessionId": "optional-session-id"
}
```

Rules the backend enforces (both HTTP and Socket.IO):

- `latitude`/`longitude` finite numeric in WGS84 ranges; `accuracy` positive and within configured
  max; valid ISO timestamp not older than configured max age or far in the future; heading 0–360;
  speed non-negative within plausibility cap.
- Updates must be sent while the Driver is online OR has an active Ride. Active Ride tracking cannot
  be disabled via preference.
- `sequence` must increase; duplicate timestamp/sequence, older timestamps and sequence conflicts
  are rejected (`409`) and never overwrite the latest location.
- Strict HTTP/Socket.IO updates require the Driver to be operationally online or on an active Ride.
  If the Driver is offline with no active Ride, the server rejects with `409 LOCATION_DRIVER_OFFLINE`.
  An active Ride continues tracking even if the Driver is offline for new dispatch (without
  re-indexing them in Part 14's dispatch GEO set).
- Legacy `PATCH /rides/location` (`{ lat, lng }`) and legacy socket `driver_location_update` remain
  compatibility aliases for older clients and route through the same validated ingestion pipeline;
  new clients should use `POST /driver/location` / `driver:location:update` with the full payload.
- Use the intervals returned by `GET /driver/location/status` (`updateIntervalsSeconds` per state)
  or the Global Settings value.

HTTP response `data`:

```json
{
  "accepted": true,
  "driverId": "driver-profile-id",
  "latitude": 38.7223,
  "longitude": -9.1393,
  "accuracy": 10,
  "recordedAt": "2026-12-01T12:00:00.000Z",
  "receivedAt": "2026-12-01T12:00:01.000Z",
  "sequence": 125,
  "source": "GPS",
  "rideId": null,
  "cacheUpdated": true,
  "geoUpdated": true,
  "suspiciousSignals": [],
  "historyStored": true,
  "trackingActive": false,
  "trackingSessionId": null,
  "location": { "...same location result..." }
}
```

If `cacheUpdated` is `false`, do not assume the latest cache/freshness was updated; keep retrying
with a new timestamp/sequence (not the old payload).

### Driver status response

`GET /driver/location/status` returns `data.status`:

```json
{
  "driverId": "...",
  "trackingEnabled": true,
  "trackingStatus": "ONLINE",
  "online": true,
  "activeRideId": null,
  "activeTrackingSessionId": null,
  "freshness": "FRESH",
  "stale": false,
  "lastUpdatedAt": "...",
  "currentLocation": { "latitude": 38.7, "longitude": -9.1, "accuracy": 10, "stale": false },
  "updateIntervalSeconds": 8,
  "updateIntervalsSeconds": {
    "OFFLINE": 0, "ONLINE": 8, "RESERVED": 4,
    "DRIVER_ASSIGNED": 4, "DRIVER_ARRIVING": 3, "DRIVER_ARRIVED": 3, "IN_PROGRESS": 3
  },
  "errors": []
}
```

`trackingStatus` values: `ACTIVE` (active Ride/session), `ONLINE`, `OFFLINE`, `DISABLED`.

## 3. Socket.IO Driver events

Connection: `io(serverUrl, { auth: { token: accessToken }, transports: ['websocket', 'polling'] })`.
The server derives the Driver room from the token (`driver:{driverId}`); do not send arbitrary IDs.

Submit with an acknowledgement callback:

```ts
socket.emit('driver:location:update', payload, (response) => {
  if (!response.acknowledged) {
    // response.code / response.message
  }
});
```

Server events:

- `driver:location:updated` — accepted update acknowledgement (same fields as HTTP `data`).
- `driver:location:error` — `{ acknowledged: false, code, message }` (validation, duplicate,
  out-of-order, rate limit, offline, auth).
- `driver:location:status` — current status (also sent once after connect and after accepted
  updates).
- `driver:tracking:started` / `driver:tracking:stopped` — active Ride tracking session changes.

Handle reconnects: Socket.IO reconnect re-authenticates; after reconnect re-call
`GET /driver/location/status`, resume with a fresh timestamp/sequence, and reconcile pending
buffered updates chronologically (do not send stale updates as latest). The server closes every socket
when a new version is released, so this happens in normal operation too.

## 4. Customer live Ride tracking

### HTTP snapshot

`GET /rides/:rideId/tracking` returns:

```json
{
  "rideId": "...",
  "rideReference": "RIDE-...",
  "status": "DRIVER_ASSIGNED",
  "rideStatus": "DRIVER_ASSIGNED",
  "available": true,
  "driver": {
    "id": "driver-profile-id",
    "firstName": "Ana",
    "lastName": "Silva",
    "averageRating": 4.9,
    "vehicle": { "vehicleType": "Sedan", "brand": "Toyota", "model": "Corolla", "color": "White", "licensePlate": "AA-00-BB" }
  },
  "location": {
    "lat": 38.7742, "lng": -9.1342,
    "latitude": 38.7742, "longitude": -9.1342,
    "accuracy": 10, "heading": 180, "speed": 35,
    "timestamp": "2026-12-01T12:00:00.000Z",
    "recordedAt": "2026-12-01T12:00:00.000Z",
    "receivedAt": "2026-12-01T12:00:01.000Z",
    "sequence": 125,
    "stale": false, "freshness": "FRESH"
  },
  "tracking": {
    "active": true, "status": "ACTIVE", "sessionId": "...", "connectionStatus": "LIVE"
  },
  "freshness": "FRESH",
  "stale": false,
  "lastUpdatedAt": "2026-12-01T12:00:01.000Z",
  "lastKnownLocation": { "..." : "last known location, even if stale" },
  "trackingEnabled": true,
  "canTrack": true
}
```

When terminal/cancelled/completed/reassigned-away, `available` is false, `location`,
`lastKnownLocation` and `lastUpdatedAt` are null, `tracking.active` is false,
`tracking.status` is `COMPLETED`/`CANCELLED`/`REVOKED`/`NONE`, and `connectionStatus` is `ENDED`.
`GET /rides/:rideId/tracking/status` returns the same tracking state without the full snapshot.

### Socket.IO Customer flow

```ts
socket.emit('ride:tracking:join', { rideId }, (ack) => {
  if (!ack.acknowledged) showError(ack.reason);
});
socket.on('ride:tracking:location', (location) => updateMap(location));
socket.on('ride:tracking:status', (status) => updateConnectionState(status));
socket.emit('ride:tracking:leave', { rideId });
```

- Join is only accepted for the owning Customer and an active tracking session; otherwise
  `ride:tracking:status` has `allowed:false`, `trackingActive:false`, `reason`.
- Initial snapshot arrives as `ride:tracking:location` with `initial: true` immediately after join,
  followed by `ride:tracking:status`. If no GPS has been received yet, no location event is emitted;
  status shows `freshness: "UNAVAILABLE"`/`stale: true`.
- Live updates: after a successful `ride:tracking:join`, `ride:tracking:location` has the same
  location fields (`driverId`, `rideId`, both `lat/lng` and `latitude/longitude`, `accuracy`,
  `heading`, `speed`, `timestamp`, `lastUpdatedAt`, `sequence`, `stale`, `freshness`). Sockets that
  have not joined, or have emitted `ride:tracking:leave`, do not receive live coordinates.
- `ride:tracking:status` values:
  - `ACTIVE` + `connectionStatus: LIVE` (fresh location) or `DEGRADED` (stale/expired GPS)
  - `COMPLETED` / `CANCELLED` / `REVOKED` + `connectionStatus: ENDED` on Ride end/reassignment/revocation
  - `LEFT` after `ride:tracking:leave`.
- Reconnect/lifecycle: fetch `GET /rides/:rideId/tracking` after disconnect/HTTP error/reconnect to
  resync; re-emit `ride:tracking:join` after reconnect; stop listening/show ended state when status
  becomes `ENDED`. Never attempt to join a previous terminal Ride; server rejects it.

## 5. Freshness and last known location UI

- Show `FRESH` as live; `STALE` as last known (use `stale`/`freshness`/`lastKnownLocation`) with a
  "last updated" label; `UNAVAILABLE` as no location yet.
- Never display stale data as current. On `connectionStatus: DEGRADED`, show reconnecting/waiting
  indicator until a newer fresh update arrives.
- When `cacheUpdated` is false for a Driver submission, show retry/offline state; do not advance the
  fresh timestamp locally.

## 6. Operator / Fleet Manager / Admin frontends

- List response shape: `{ meta: { page, limit, total, totalPage }, data: { locations: [ { driverId,
  firstName, lastName, online, vehicle, freshness, stale, lastUpdatedAt, location: {...} } ] } }`.
- Single response shape: `data.location` is one row from the list.
- These endpoints return only current location data; no historical tracking is exposed to Operator
  or Fleet Manager roles. Fleet Manager needs `DRIVER_VIEW`; if they belong to multiple Operators
  send `X-Operator-Id`.
- Admin current locations: `GET /admin/drivers/locations`; history
  `GET /admin/drivers/:driverId/location/history?page=&limit=&reason=`; monitoring
  `GET /admin/location/monitoring`; HTML/JSON error `code` indicates permission/step-up/audit
  failures.
- Do not log/display raw coordinates in analytics dashboards/logs; use the provided location
  snapshot only in map UI.

## 7. Error handling quick reference

| Status | Codes to handle |
|---|---|
| 400/422 | `VALIDATION_ERROR`, `LOCATION_INVALID_*`, `LOCATION_STALE_UPDATE`, `LOCATION_ACCURACY_TOO_LOW`, `LOCATION_INVALID_SPEED`, `LOCATION_INVALID_HEADING` |
| 403 | `LOCATION_TRACKING_NOT_AUTHORIZED`, `LOCATION_TRACKING_REVOKED`, `RIDE_TRACKING_ACCESS_DENIED`, `RBAC_PERMISSION_DENIED`, `RBAC_MEMBERSHIP_INACTIVE`, `AUTH_STEP_UP_REQUIRED` |
| 404 | `RIDE_NOT_FOUND`, `DRIVER_NOT_FOUND`, `GEOFENCE_NOT_FOUND` |
| 409 | `LOCATION_DUPLICATE_UPDATE`, `LOCATION_OUT_OF_ORDER_UPDATE`, `LOCATION_SEQUENCE_CONFLICT`, `LOCATION_TRACKING_DISABLED`, `LOCATION_TRACKING_REQUIRED_FOR_ACTIVE_RIDE`, `LOCATION_DRIVER_OFFLINE`, `RIDE_TRACKING_UNAVAILABLE` |
| 429/503 | `RATE_LIMIT_EXCEEDED`, `RATE_LIMIT_UNAVAILABLE`, `LOCATION_CACHE_UNAVAILABLE` |

Handle socket errors via `driver:location:error` / `ride:tracking:status`; always branch on `code`.
