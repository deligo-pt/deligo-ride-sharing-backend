# Part 14: Ride Matching & Dispatch

For Driver app, Admin panel and any client listening for dispatch updates. All paths start with
`/api/v1`. Shared auth/envelope rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Part 14 owns discovery, offers, reservations and dispatch recovery. Ride status/history and final
assignment remain owned by Part 13: a Driver toast/offer acceptance ultimately creates a normal
`DRIVER_ASSIGNED` Ride.

---

## 1. Driver endpoints

All Driver endpoints require `Authorization: Bearer <driverAccessToken>` and role `DRIVER`. They
always operate on the authenticated Driver only; no Driver id is accepted in the request.

### `GET /api/v1/driver/dispatch/offers`

Returns the Driver's own active offers (`PENDING`/`SENT`, unexpired), newest first.

`200`:
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Active dispatch offers retrieved successfully",
  "data": {
    "offers": [
      {
        "offerId": "2f9d2e0a-...",
        "rideId": "1a80a9e8-...",
        "status": "SENT",
        "deliveryStatus": "ACKNOWLEDGED",
        "offeredAt": "2026-12-15T10:00:00.000Z",
        "sentAt": "2026-12-15T10:00:00.100Z",
        "expiresAt": "2026-12-15T10:00:20.100Z",
        "respondedAt": null,
        "rejectionReason": null,
        "ride": {
          "rideReference": "RIDE-20261215-ABCDEF12",
          "pickup": { "address": "Aeroporto de Lisboa", "lat": 38.7742, "lng": -9.1342 },
          "dropoff": { "address": "Gare do Oriente", "lat": 38.7678, "lng": -9.099 },
          "vehicleType": "Sedan",
          "vehicleClass": "ECONOMY",
          "passengerCount": 1,
          "estimatedDistance": 3.4,
          "estimatedDuration": 10,
          "estimatedFare": 9.5,
          "currency": "EUR"
        }
      }
    ]
  }
}
```
Offer disclosure is minimal: Customer name, phone, email, payment details and instructions are never
returned before assignment.

### `POST /api/v1/driver/dispatch/offers/:offerId/accept`

No body. Verifies own offer, `SENT` status, expiry, Ride state, no existing active assignment,
availability and centralized eligibility, then calls Part 13's atomic assignment.

`200`:
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Dispatch offer accepted successfully",
  "data": {
    "ride": { "id": "...", "status": "DRIVER_ASSIGNED", "driverProfileId": "..." },
    "offer": { "offerId": "...", "status": "ACCEPTED", "respondedAt": "..." },
    "alreadyAccepted": false
  }
}
```
Repeating accept for an already-won offer returns `200` with `alreadyAccepted: true`.

Errors:

| Status | Code | Cause |
|---|---|---|
| 403 | `OFFER_NOT_OWNED` | Offer belongs to another Driver |
| 403 | `DRIVER_NOT_ELIGIBLE` | Eligibility/Operator/association/vehicle refused (`errorSources` carries reasons) |
| 404 | `OFFER_NOT_FOUND` / driver profile 404 | Offer/Profile missing |
| 409 | `OFFER_EXPIRED` | Past `expiresAt`/timed out; Ride unchanged |
| 409 | `OFFER_NOT_ACCEPTABLE` / `OFFER_ALREADY_RESPONDED` | Rejected/withdrawn/conflicting response |
| 409 | `RIDE_ALREADY_ASSIGNED` | Ride already assigned/arriving/arrived to another Driver; takeover blocked |
| 409 | `INVALID_RIDE_STATUS` | Ride cancelled/terminal/invalid state |
| 409 | `DRIVER_NOT_AVAILABLE` | Offline/busy/reserved |
| 409 | `RIDE_OPERATION_CONFLICT` | Concurrent state change; refresh Ride/offers |

Compatibility: `PATCH /api/v1/rides/:id/accept` calls the same Part 14 accept flow and returns
`data.ride`; do not implement a second client-side acceptance path.

### `POST /api/v1/driver/dispatch/offers/:offerId/reject`

Body:
```json
{ "rejectionReason": "Too far" }
```
`rejectionReason` is optional (max 500 chars; `reason` accepted as alias). Returns
`data: { offer, alreadyRejected }`. Duplicate reject returns `200` with `alreadyRejected: true`.
Conflicts: `409 OFFER_EXPIRED` (if expired), `409 OFFER_ALREADY_RESPONDED` (if accepted),
`409 OFFER_NOT_ACCEPTABLE`, `403 OFFER_NOT_OWNED`, `404 OFFER_NOT_FOUND`.

### `GET /api/v1/driver/dispatch/status`

`200`:
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "status": {
      "userId": "...",
      "driverProfileId": "...",
      "isAvailable": true,
      "eligibilityStatus": "ELIGIBLE",
      "eligible": true,
      "eligibleForDispatch": true,
      "reasonCodes": [],
      "reasons": [{ "code": "EXAMPLE", "message": "..." }],
      "hasFreshLocation": true,
      "redisAvailable": true,
      "activeOfferCount": 1,
      "activeRideId": null,
      "offerTimeoutSeconds": 20
    }
  }
}
```
Use `hasFreshLocation`/`isAvailable`/`eligibleForDispatch` to guide the Driver UI. Without a fresh
location the Driver is not discoverable.

### `PATCH /api/v1/driver/dispatch/availability`

Body:
```json
{ "isAvailable": true }
```
`200` returns the same `data.status` shape. Going online runs eligibility checks; going offline
clears dispatch presence. `403 DRIVER_NOT_ELIGIBLE` when eligibility refuses going online (structured
reasons in `errorSources`), `422` for non-boolean body.

Keep sending location with existing `PATCH /api/v1/rides/location` (`{ "lat": ..., "lng": ... }`) while
online; Part 14 uses the freshness threshold configured by the backend.

---

## 2. Socket.IO contract

### Connection and rooms

Connect with the existing access token:
```js
import { io } from 'socket.io-client';
const socket = io(serverUrl, { auth: { token: driverAccessToken } });
```
- Handshake verifies token, active session and account. A Driver socket requires an active
  DriverProfile.
- Server automatically joins `user_{userId}`, `session_{sessionId}` and, for Drivers,
  `driver_dispatch_{driverProfileId}`.
- The Driver dispatch room id is derived from the verified session on the server. Clients cannot
  join another Driver's room.
- `join_ride` remains authorized like REST: a Driver not assigned to the Ride (or another unauthorized
  user) receives an `error` event `{ "message": "Ride not found or you are not allowed to join it." }`.

### Server -> Client: `driver_offer`

Sent to `driver_dispatch_{driverProfileId}` after the offer is durably persisted. Payload matches the
minimal offer object from `GET /driver/dispatch/offers`:

```js
socket.on('driver_offer', (offer, ack) => {
  // offer.offerId, offer.rideId, offer.expiresAt, offer.ride.pickup/dropoff...
  // Display accept/reject UI with countdown to expiresAt.
  ack?.({ acknowledged: true, offerId: offer.offerId });
});
```
The optional acknowledgement drives server delivery status:

| Status | Meaning |
|---|---|
| `PERSISTED` | Offer saved, transport not attempted yet |
| `DELIVERY_ATTEMPTED` | Socket emit attempted, no receipt/ack |
| `DELIVERED` | Emitted to a connected Driver socket |
| `ACKNOWLEDGED` | Client acknowledged via callback |
| `DELIVERY_FAILED` | Socket unavailable/failed; offer still durable in REST |

If Socket delivery fails or the client is offline, the offer remains in `GET
/api/v1/driver/dispatch/offers` and can still be accepted/rejected until `expiresAt`. Optional push
fallback may notify the Driver through the existing notification channel when enabled by backend
configuration; always refresh offers via REST on app resume/notification tap.

### Ride updates

Assignment/cancellation continues through existing Part 13 Socket events/rooms (`ride_status_updated`
/ notifications) after dispatch succeeds. Only join `ride_<id>` after the Ride is assigned/authorized.

---

## 3. Admin endpoints

All require `Authorization: Bearer <adminAccessToken>` with `ADMIN` or `SUPER_ADMIN`. Other roles get
`403`; missing token `401`. The `ADMIN` role alone grants nothing: without the permission the answer is
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /admin/dispatch/sessions`, `/:sessionId`, `/rides/:rideId/attempts` | `admin:dispatch:view` | none |
| `POST /admin/dispatch/rides/:rideId/retry` | `admin:dispatch:retry` | none |
| `POST /admin/dispatch/rides/:rideId/cancel` | `admin:dispatch:stop` | `ACCOUNT_SECURITY_CHANGE` |

A step-up action also needs the `X-Step-Up-Token` header, for `SUPER_ADMIN` too
([how](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up));
without it: `403 AUTH_STEP_UP_REQUIRED`.

### `GET /api/v1/admin/dispatch/sessions`

Query: `page` (default 1), `limit` (1-100, default 20), optional `status` (`PENDING`, `SEARCHING`,
`OFFER_SENT`, `WAITING_FOR_RESPONSE`, `ASSIGNED`, `REASSIGNING`, `NO_DRIVER_FOUND`, `CANCELLED`,
`FAILED`), optional `rideId` UUID.

`200`:
```json
{
  "success": true,
  "statusCode": 200,
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 },
  "data": {
    "sessions": [
      {
        "id": "session-uuid",
        "rideId": "ride-uuid",
        "status": "WAITING_FOR_RESPONSE",
        "searchRound": 1,
        "currentRadiusKm": 5,
        "startedAt": "...",
        "completedAt": null,
        "failureReason": null,
        "ride": { "id": "...", "rideReference": "RIDE-...", "status": "SEARCHING", "vehicleType": "Sedan" },
        "attemptCount": 1,
        "offerCount": 1,
        "createdAt": "...",
        "updatedAt": "..."
      }
    ]
  }
}
```

### `GET /api/v1/admin/dispatch/sessions/:sessionId`

`200` returns `data.session` with session fields, `ride` summary, `attempts[]` (driverProfileId,
driverUserId, offerId, status, searchRound, distanceKm, timestamps, rejectionReason, metadata,
offer summary), `offers[]` and `history[]` (action/fromStatus/toStatus/actor/reason/correlationId/
timestamp). Missing session: `404 DISPATCH_SESSION_NOT_FOUND`.

### `GET /api/v1/admin/dispatch/rides/:rideId/attempts`

`200`:
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "ride": { "id": "ride-uuid", "rideReference": "RIDE-...", "status": "SEARCHING" },
    "attempts": []
  }
}
```
`attempts[]` has the same shape as in the session details.
Unknown Ride: `404 RIDE_NOT_FOUND`.

### `POST /api/v1/admin/dispatch/rides/:rideId/retry`

Body optional `{ "reason": "Resume search" }`. Allowed **only** for an active `SEARCHING` Ride with
no active dispatch session (for example after Admin stopped dispatch). Terminal
`NO_DRIVER_FOUND`/`EXPIRED`/`CANCELLED`/`COMPLETED` Rides are never reopened.

`200` returns `data.session` for the new session epoch (`restartedFromSessionId` points to the
previous session). Errors: `409 DISPATCH_NOT_RETRYABLE` (not SEARCHING/terminal),
`409 DISPATCH_ALREADY_ACTIVE` (active session already exists), `404 RIDE_NOT_FOUND`.

### `POST /api/v1/admin/dispatch/rides/:rideId/cancel`

Body optional `{ "reason": "Pause for investigation" }`. Stops dispatch only: cancels the active
DispatchSession, withdraws outstanding offers/attempts, releases reservations, notifies offered
Drivers and leaves Ride status unchanged (`SEARCHING`). Repeated call is idempotent and returns the
same/latest session. `200` returns `data.session`; no session exists -> `404
DISPATCH_SESSION_NOT_FOUND`.

Both retry and stop write audit log entries (`DISPATCH_RETRIED`, `DISPATCH_STOPPED`).

---

## 4. Complete Part 14 error reference

| Code | HTTP | Meaning |
|---|---|---|
| `DISPATCH_SESSION_NOT_FOUND` | 404 | Session missing |
| `DISPATCH_ATTEMPT_NOT_FOUND` | 404 | Attempt resource missing (reserved) |
| `OFFER_NOT_FOUND` | 404 | Offer missing |
| `OFFER_NOT_OWNED` | 403 | Offer belongs to another Driver |
| `OFFER_NOT_ACCEPTABLE` | 409 | Offer not in acceptable state |
| `OFFER_EXPIRED` | 409 | Offer past expiry/timed out |
| `OFFER_ALREADY_RESPONDED` | 409 | Incompatible repeat response |
| `DRIVER_NOT_AVAILABLE` | 409 | Offline/busy/reserved |
| `DRIVER_NOT_ELIGIBLE` | 403 | Central eligibility refused (also Part 13 code) |
| `DISPATCH_ACCESS_DENIED` | 403 | Resource-level denied |
| `DISPATCH_NOT_RETRYABLE` | 409 | Retry on non-SEARCHING/non-retryable Ride |
| `DISPATCH_ALREADY_ACTIVE` | 409 | Active session already exists |
| `DISPATCH_REDIS_UNAVAILABLE` | 503 | Discovery fail-closed/degraded |
| `DISPATCH_SERVICE_UNAVAILABLE` | 503 | Dispatch dependency unavailable |
| `DISPATCH_OPERATION_CONFLICT` | 409 | Guarded state conflict |
| `RIDE_ALREADY_ASSIGNED` | 409 | Part 13 takeover/assignment boundary |
| `INVALID_RIDE_STATUS` | 409 | Part 13 status boundary |
| `RIDE_NOT_FOUND` | 404 | Part 13 missing Ride |
| `VALIDATION_ERROR` | 422 | Invalid body/params/query |

Branch on `code`, never on message text. Retry on `409 RIDE_OPERATION_CONFLICT`/
`DISPATCH_OPERATION_CONFLICT` only after refreshing offer/Ride state; do not retry accept after
`OFFER_EXPIRED`, `OFFER_NOT_ACCEPTABLE`, `RIDE_ALREADY_ASSIGNED`, or `INVALID_RIDE_STATUS`.

---

## 5. Integration notes

- Part 14 dispatch starts when Part 13 commits a Ride in `SEARCHING`; customers continue using Part 13
  booking/tracking endpoints and receive normal Ride notifications/status updates.
- A Driver cancellation before the trip starts re-dispatches the ride only when the platform setting
  `dispatch.reassignment.auto_cases` includes `DRIVER_CANCELLATION` (its default comes from the
  `DISPATCH_AUTO_REASSIGN_CASES` environment variable, empty unless set); otherwise the ride is
  cancelled.
- Offers and sessions are time-limited; always show remaining time from `expiresAt` and refresh
  offers/status on reconnect/resume.
