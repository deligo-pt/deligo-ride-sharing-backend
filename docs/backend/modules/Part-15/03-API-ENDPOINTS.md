# 03 - API Endpoints

Base path: `/api/v1`. All endpoints require `Authorization: Bearer <accessToken>`. Response envelope:
`{ success, statusCode, message, data, meta? }` (errors additionally carry `code`, `errorSources`,
`meta?`).

## Driver APIs

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/driver/location` | Submit validated GPS location (rate-limited). |
| GET | `/driver/location/current` | Get own current stored location/freshness/tracking status. |
| GET | `/driver/location/status` | Get own tracking status, active Ride/session, update intervals. |
| PATCH | `/driver/location/tracking` | Update preference `{ "trackingEnabled": boolean }`. |
| PATCH | `/rides/location` | Legacy Part 13 compatibility alias to the same validated pipeline (`{ lat, lng }`). |

`POST /driver/location` body (§5.1):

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

`latitude`, `longitude`, `accuracy`, `timestamp` are required; others optional. Response `data`
contains the accepted result (`accepted`, `driverId`, coordinates, `recordedAt`, `receivedAt`,
`sequence`, `source`, `rideId`, `cacheUpdated`, `geoUpdated`, `suspiciousSignals`, `historyStored`,
`trackingActive`, `trackingSessionId`) and nested `location`.

## Customer APIs

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/rides/:rideId/tracking` | Initial/current tracking snapshot for the owning Customer. |
| GET | `/rides/:rideId/tracking/status` | Current tracking status (active/ended, freshness, session). |

Snapshot includes `rideId`, `rideReference`, `status`/`rideStatus`, `available`, `driver` (minimal
public identity + rating + vehicle), `location` (`lat`, `lng`, `latitude`, `longitude`, `accuracy`,
`heading`, `speed`, `timestamp`, `recordedAt`, `receivedAt`, `sequence`, `stale`, `freshness`),
`tracking` (`active`, `status`, `sessionId`, `connectionStatus`), `freshness`, `stale`,
`lastUpdatedAt`, `lastKnownLocation`, `trackingEnabled`, `canTrack`.

## Operator APIs (TVDE_OPERATOR own approved Operator)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/operator/drivers/locations` | List permitted associated Drivers' current locations (paginated). |
| GET | `/operator/drivers/:driverId/location` | Get one permitted associated Driver's current location. |

## Fleet Manager APIs (active OperatorMember, `DRIVER_VIEW`, approved Operator)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/fleet-manager/drivers/locations` | List permitted Driver locations. |
| GET | `/fleet-manager/drivers/:driverId/location` | Get one permitted Driver current location. |

Multiple active memberships require `X-Operator-Id` (existing operator-scope middleware).

## Admin APIs

| Method | Endpoint | Permission |
|---|---|---|
| GET | `/admin/drivers/locations` | `admin:driver-location:view` |
| GET | `/admin/drivers/:driverId/location/history` | `admin:driver-location:history-view` (step-up `SENSITIVE_DATA_ACCESS`, data-access audited) |
| GET | `/admin/location/monitoring` | `admin:location:monitoring-view` |
| GET | `/admin/location/geofences` | `admin:geofence:view` |
| POST | `/admin/location/geofences` | `admin:geofence:manage` |
| PATCH | `/admin/location/geofences/:geofenceId` | `admin:geofence:manage` |

List query: `page`, `limit` (1–100), optional `online`, `stale`, `driverId`, `operatorId`.
History query: `page`, `limit`, optional `rideId`, `fromDate`, `toDate`, `reason`.

## Socket.IO events (colon namespace, authenticated)

Client → Server:

- `driver:location:update` → calls the same ingestion pipeline; ack/response object.
- `ride:tracking:join` `{ "rideId": "uuid" }` → validation + initial snapshot.
- `ride:tracking:leave` `{ "rideId": "uuid" }`.

Server → Client:

- `driver:location:updated` (accepted update ack)
- `driver:location:error` (`{ acknowledged:false, code, message }`)
- `driver:location:status` (current status; also emitted on connect)
- `driver:tracking:started`, `driver:tracking:stopped`
- `ride:tracking:location` (live location; `initial: true` on join snapshot)
- `ride:tracking:status` (allowed/denied/revoked/completed/left status)

Legacy socket events (`driver_location_update`, `live_location`, `join_ride`) remain supported;
legacy location updates route through the validated pipeline.

### Rooms (server-authorized)

- `driver:{driverId}` — derived from authenticated Driver session.
- `customer:{customerId}` - derived from authenticated Customer profile (lifecycle/status only;
  live coordinates are sent only to an authorized `ride:{rideId}` room).
- `ride:{rideId}` — joined only after `ride:tracking:join` authorization; left/removed on
  completion, cancellation or reassignment.
- `operator:{operatorId}` — joined for approved Operator / active Fleet Manager with `DRIVER_VIEW`.

### Internal system events (existing platform outbox)

`location.updated`, `driver.location.stale`, `driver.location.invalid`,
`driver.location.suspicious`, `driver.tracking.started`, `driver.tracking.stopped`,
`ride.tracking.started`, `ride.tracking.completed`, `ride.tracking.revoked`,
`location.geofence.entered`, `location.geofence.exited`.

Payloads carry identifiers/codes only (no raw coordinates); high-frequency `location.updated` is
not duplicated into a second event system.

## Part 13 integration

`LocationGeofenceService.verifyPickupArrival` is called by Part 13's arrival flow. It returns
`{ verified, distanceMeters, radiusMeters, locationFresh, accuracyAccepted, verifiedAt }`; Part 15
never changes Ride status.
