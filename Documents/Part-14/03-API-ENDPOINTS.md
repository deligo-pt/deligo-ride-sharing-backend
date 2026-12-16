# Part 14 - API Endpoints

All routes are under `/api/v1`. Responses use the shared envelope
`{ success, statusCode, message, data, meta? }`; errors use
`{ success:false, statusCode, message, code, errorSources }`.

Only the endpoints from Part 14 §12 are exposed, plus the existing Part 13 compatibility adapters.

## 1. Driver endpoints (role `DRIVER`)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/driver/dispatch/offers` | Own active offers (`PENDING`/`SENT`, unexpired) |
| POST | `/driver/dispatch/offers/:offerId/accept` | Accept own offer |
| POST | `/driver/dispatch/offers/:offerId/reject` | Reject own offer |
| GET | `/driver/dispatch/status` | Own availability, eligibility, location freshness and active state |
| PATCH | `/driver/dispatch/availability` | Toggle own availability (`{ "isAvailable": boolean }`) |

### `GET /driver/dispatch/offers`
Response `data.offers[]` (minimal offer disclosure, no Customer PII/instructions):
```json
{
  "offerId": "uuid",
  "rideId": "uuid",
  "status": "SENT",
  "deliveryStatus": "ACKNOWLEDGED",
  "offeredAt": "ISO-8601",
  "sentAt": "ISO-8601",
  "expiresAt": "ISO-8601",
  "respondedAt": null,
  "rejectionReason": null,
  "ride": {
    "rideReference": "RIDE-...",
    "pickup": { "address": "Aeroporto de Lisboa", "lat": 38.7742, "lng": -9.1342 },
    "dropoff": { "address": "Gare do Oriente", "lat": 38.7678, "lng": -9.099 },
    "vehicleType": "Sedan",
    "vehicleClass": "ECONOMY",
    "passengerCount": 1,
    "estimatedDistance": 3,
    "estimatedDuration": 10,
    "estimatedFare": 9.5,
    "currency": "EUR"
  }
}
```
`DISPATCH_OFFER_DISCLOSURE=STANDARD` additionally includes place references/metadata.

### `POST /driver/dispatch/offers/:offerId/accept`
No body. Verifies own offer, `SENT` status, expiry, Ride state, no existing active assignment,
availability and authoritative eligibility, then calls Part 13's atomic assignment service.
Response `data: { ride, offer, alreadyAccepted }`. Losing/late accepts never modify the Ride.

| Situation | Result |
|---|---|
| Own valid offer | `200`, Ride `DRIVER_ASSIGNED`, winning offer `ACCEPTED`, competing offers `WITHDRAWN` |
| Repeated accept of already-won offer | `200`, `alreadyAccepted: true` |
| Another Driver's offer | `403 OFFER_NOT_OWNED` |
| Expired offer | `409 OFFER_EXPIRED`, Ride unchanged |
| Rejected/withdrawn/timed-out offer | `409 OFFER_NOT_ACCEPTABLE` |
| Ride already assigned/arriving/arrived | `409 RIDE_ALREADY_ASSIGNED` |
| Cancelled/terminal/invalid Ride state | `409 INVALID_RIDE_STATUS` |
| Driver no longer eligible | `403 DRIVER_NOT_ELIGIBLE` |
| Driver unavailable/busy | `409 DRIVER_NOT_AVAILABLE` |

### `POST /driver/dispatch/offers/:offerId/reject`
Body optional: `{ "rejectionReason": "Too far", "reason": "alias" }`. Persists `REJECTED`,
releases reservation, marks attempt `REJECTED`, enqueues `DRIVER_OFFER_REJECTED` and advances dispatch.
Repeated reject returns `200` with `alreadyRejected: true`.

### `GET /driver/dispatch/status`
Response `data.status`:
```json
{
  "userId": "uuid",
  "driverProfileId": "uuid",
  "isAvailable": true,
  "eligibilityStatus": "ELIGIBLE",
  "eligible": true,
  "eligibleForDispatch": true,
  "reasonCodes": [],
  "reasons": [],
  "hasFreshLocation": true,
  "redisAvailable": true,
  "activeOfferCount": 0,
  "activeRideId": null,
  "offerTimeoutSeconds": 20
}
```

### `PATCH /driver/dispatch/availability`
Body `{ "isAvailable": true }`. Delegates to `EligibilityService.setAvailability`; going online
never bypasses eligibility. Going offline clears dispatch Redis presence. Returns updated status.

## 2. Admin endpoints (role `ADMIN` or `SUPER_ADMIN`)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/admin/dispatch/sessions` | List dispatch sessions (`page`, `limit`, `status`, `rideId`) |
| GET | `/admin/dispatch/sessions/:sessionId` | Session details with attempts/offers/history |
| GET | `/admin/dispatch/rides/:rideId/attempts` | Attempt history for a Ride |
| POST | `/admin/dispatch/rides/:rideId/retry` | Authorized retry for an active `SEARCHING` Ride |
| POST | `/admin/dispatch/rides/:rideId/cancel` | Stop dispatch only (does not cancel the Ride) |

### List sessions
Query: `page` (default 1), `limit` (default 20, max 100), optional `status` (`DispatchSessionStatus`)
and `rideId` (UUID). Response `data.sessions[]` with ride summary and attempt/offer counts,
`meta: { page, limit, total, totalPage }`.

### Session details
Response `data.session` includes session fields, ride summary, `attempts[]` (with driver profile/user
ids, offer state), `offers[]` and `history[]`. No sensitive Customer/Driver contact PII.

### Ride attempts
Response `data: { ride: { id, rideReference, status }, attempts: [...] }`.

### Retry (`POST /admin/dispatch/rides/:rideId/retry`)
Body optional `{ "reason": "..." }`. Strictly allowed only when the Ride is still `SEARCHING` and has
no active session (for example after `POST .../cancel` stopped dispatch). Terminal
`NO_DRIVER_FOUND`/`EXPIRED`/`CANCELLED`/`COMPLETED` Rides are **never** reopened (`409
DISPATCH_NOT_RETRYABLE`). If an active session exists returns `409 DISPATCH_ALREADY_ACTIVE`. Records
`audit_logs` action `DISPATCH_RETRIED`, creates a new session epoch (`restartedFromSessionId`) and
enqueues `DISPATCH_RESTARTED`.

### Stop dispatch (`POST /admin/dispatch/rides/:rideId/cancel`)
Body optional `{ "reason": "..." }`. Marks active session `CANCELLED` with
`ADMIN_STOPPED` metadata/reason, withdraws open offers and attempts, releases reservations, notifies
offered Drivers, enqueues `DISPATCH_FAILED`, audits `DISPATCH_STOPPED`, and leaves Ride status
untouched (still `SEARCHING`). Repeated call is idempotent.

## 3. Part 13 compatibility adapters

- `PATCH /rides/:id/accept` delegates to the same Part 14 `acceptDispatchOffer` service (no second
  acceptance implementation). Keeps existing response shape `data: { ride }`.
- `POST /admin/rides/:rideId/reassign` remains the authorized Part 13/Admin direct reassignment
  boundary; it clears stale arrival timestamps, reconciles previous Driver availability, audits and
  notifies. `IN_PROGRESS` is rejected. For a new search round without a named Driver, Part 14 provides
  the internal `reassignRideWithNewDispatch` contract used by authorized flows and optional
  `DRIVER_CANCELLATION` automatic reassignment.

## 4. Socket.IO contract

### Authentication and rooms
- Handshake uses the existing access token (`auth.token` or `Authorization: Bearer ...`), verified
  with session/account checks.
- Every authenticated socket joins `user_{userId}` and `session_{sessionId}`.
- A `DRIVER` socket additionally joins the server-derived room `driver_dispatch_{driverProfileId}`.
  The room id comes from the verified session's DriverProfile; clients cannot request another
  Driver's room.
- `join_ride` continues to use REST-equivalent ride access authorization and denies unauthorized
  rooms with an `error` event.

### Server -> Client event: `driver_offer`
Emitted to `driver_dispatch_{driverProfileId}` after the offer is persisted. Payload is identical to
the minimal offer object returned by `GET /driver/dispatch/offers`. The client may acknowledge:
```js
socket.on('driver_offer', (offer, ack) => {
  // display offer
  ack?.({ acknowledged: true, offerId: offer.offerId });
});
```
Server delivery tracking distinguishes persisted (`PERSISTED`), delivery attempted
(`DELIVERY_ATTEMPTED`), delivered (`DELIVERED`), acknowledged (`ACKNOWLEDGED`) and failed
(`DELIVERY_FAILED`). Socket failure never removes the durable offer; it remains retrievable via
`GET /driver/dispatch/offers` and expirable/acceptable until `expiresAt`.

## 5. Domain events

Part 13 outbox events consumed by dispatch (idempotent): `RIDE_REQUESTED`, `RIDE_SEARCH_STARTED`,
`RIDE_CANCELLED`, `RIDE_NO_DRIVER_FOUND`, `RIDE_EXPIRED`, `RIDE_DRIVER_ASSIGNED`,
`RIDE_DRIVER_REASSIGNED`.

Part 14 `dispatch_event_outbox` events: `dispatch.started`, `driver.offer.created`,
`driver.offer.sent`, `driver.offer.accepted`, `driver.offer.rejected`, `driver.offer.expired`,
`driver.offer.withdrawn`, `dispatch.failed`, `dispatch.restarted`, `driver.eligibility.changed`,
`driver.availability.changed` (enum values are uppercase in the table; payloads include version,
timestamp, correlationId, ride/session/offer/driver ids and minimal metadata). Event IDs, version,
correlation ID and idempotency keys are used for duplicate-safe consumption; no unnecessary PII is
included.
