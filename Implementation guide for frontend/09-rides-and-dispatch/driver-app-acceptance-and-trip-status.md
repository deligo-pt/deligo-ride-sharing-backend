# Driver App: Acceptance and Trip Status

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Nearby/search

### `POST /api/v1/rides/search`

Customer-only; included here for context. Drivers do not call it. The Driver receives a `RIDE_REQUEST`
notification and Socket.IO event when dispatched. The response is documented in
[the customer booking guide](customer-app-booking-and-fares.md#nearby-drivers).

## 2. Update location

### `PATCH /api/v1/rides/location`

Driver only.

```json
{ "lat": 38.7223, "lng": -9.1393 }
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Location updated successfully",
  "data": { "message": "Location updated successfully." }
}
```

Also emits live location to the ride room over Socket.IO after joining it.

Keep sending the location while online, well within every 5 minutes. Without it the Driver drops out
of search.

## 3. Read the current ride and history

### `GET /api/v1/driver/rides/current`

Returns `data.ride` for the live assigned ride (`DRIVER_ASSIGNED`, `DRIVER_ARRIVING`,
`DRIVER_ARRIVED`, `IN_PROGRESS`, or the legacy `ACCEPTED`/`EMERGENCY`), or `null`.

### `GET /api/v1/driver/rides/history`

Query: `page?`, `limit?` (max 100), `status?`. Paginated assigned-ride history.

### `GET /api/v1/rides/:id`

Driver sees only an assigned ride. `200` returns `data.ride` with customer name/average rating.
Another Driver's ride is `404 RIDE_NOT_FOUND`.

## 4. Accept a ride

> **Part 14 update:** Drivers should use the full dispatch flow in
> [Part 14: matching and dispatch](14-part-14-matching-and-dispatch.md): listen for the Socket.IO
> `driver_offer` event (or `GET /api/v1/driver/dispatch/offers`), then `POST
> /api/v1/driver/dispatch/offers/:offerId/accept` or `/reject`. `PATCH /api/v1/rides/:id/accept`
> below is a compatibility adapter that delegates to the same Part 14 accept flow; offers are
> `SENT` (unexpired) rather than legacy `ACTIVE`.

### `PATCH /api/v1/rides/:id/accept`

No body. Driver must be online, eligible for the ride's vehicle type, and among the Drivers this ride
was offered to (with an unexpired `SENT` offer).

`200` returns `data.ride` with `status: "DRIVER_ASSIGNED"` (old rows may still say `ACCEPTED`;
treat them the same).

The server:

- re-runs the authoritative eligibility check against the database;
- validates the active Operator association, Operator licence, approved Vehicle and active
  Driver-Vehicle assignment;
- requires that Dispatch actually offered this ride to the Driver and the `SENT` offer is unexpired
  (see Part 14 for `OFFER_EXPIRED`/`OFFER_NOT_ACCEPTABLE`);
- refuses to replace another Driver's active assignment (`409 RIDE_ALREADY_ASSIGNED`); only an Admin
  or internal Dispatch reassignment can do that;
- marks the Driver unavailable (`isAvailable: false`, `resumeOnlineAfterRide: true`);
- claims the ride with a status + version guard and writes `RideStatusHistory`;
- marks the winning offer `ACCEPTED` and withdraws every other outstanding offer;
- records a `RideAssignment` and publishes `RIDE_DRIVER_ASSIGNED`;
- notifies the customer.

Errors:

| Status | Code | Cause |
|---|---|---|
| `403` | `DRIVER_NOT_ELIGIBLE` | Eligibility/association/vehicle/licence refused (reasons in `errorSources`). |
| `403` | `RIDE_ACCESS_DENIED` | Ride not offered to this Driver. |
| `404` | `RIDE_NOT_FOUND` / driver-profile 404 | Ride/Driver profile missing. |
| `409` | `DRIVER_NOT_AVAILABLE` / `RIDE_ALREADY_ASSIGNED` | Offline/busy or the ride already has an active assignment. |
| `409` | `RIDE_OPERATION_CONFLICT` | Concurrent state change; refresh. |

## 5. Trip actions

Use the dedicated endpoints in this order:

| Step | Endpoint | New status |
|---|---|---|
| Travelling to pickup | `POST /api/v1/driver/rides/:rideId/arriving` | `DRIVER_ARRIVING` |
| At pickup | `POST /api/v1/driver/rides/:rideId/arrived` | `DRIVER_ARRIVED` |
| Start trip | `POST /api/v1/driver/rides/:rideId/start` | `IN_PROGRESS` |
| Finish trip | `POST /api/v1/driver/rides/:rideId/complete` | `COMPLETED` |

Location bodies are optional; if sent, include both `lat` and `lng`:

```json
{ "lat": 38.7223, "lng": -9.1393 }
```

For `arrived`, the point must be within `RIDE_DRIVER_ARRIVAL_RADIUS_KM` (default 200 m) of the ride
pickup. If you omit it, the server uses your last location sent to `PATCH /rides/location`. If neither
exists the call is `400 RIDE_ARRIVAL_LOCATION_REQUIRED`; outside the radius is
`400 RIDE_DRIVER_NOT_AT_PICKUP`. The same check applies to the legacy `PATCH /rides/:id/status`.

Completion body:

```json
{
  "actualDistanceKm": 10,
  "actualDurationMinutes": 20,
  "finalDistanceKm": 10,
  "finalDurationMinutes": 20,
  "tolls": 1.5,
  "waitingTimeMinutes": 2,
  "endLocation": { "lat": 38.76, "lng": -9.09 }
}
```

Each success returns `data.ride`. Completion returns
`{ ride, fareBreakdown, alreadyCompleted }`.

Rules:

- Only the assigned Driver can act; another Driver gets `403 RIDE_DRIVER_NOT_ASSIGNED`.
- A duplicate start is `409 RIDE_ALREADY_STARTED`; a duplicate arrival is a no-op.
- A duplicate completion returns `200` with `alreadyCompleted: true` and writes nothing new.
- Completion first rejects untrusted values: distance must be > 0 and <= 1,000 km, duration > 0 and
  <= 1,440 minutes, and neither may exceed `max(3x estimate, estimate + 10 km / 30 min)`. Tolls are
  capped at EUR 200 and waiting time at 180 minutes. A violation is
  `400 RIDE_FINAL_TELEMETRY_INVALID` and the ride stays `IN_PROGRESS`.
- Completion then calculates the final fare, marks the ride rating-eligible, releases/updates promo
  usage, increments ride counts, closes the assignment and may switch the Driver back online.
- Payment is separate. A pending/failed payment never changes `COMPLETED`.

The legacy `PATCH /api/v1/rides/:id/status` still works for
`{ "status": "DRIVER_ARRIVED" | "IN_PROGRESS" | "COMPLETED" }` and maps to the same operations.
Prefer the dedicated routes.

### Eligibility or account changes during a ride

Losing eligibility (including a suspension of the Driver, the Vehicle or the Operator) always stops
new dispatch. What happens to the current ride depends on whether the trip has started:

| Ride status | What happens |
|---|---|
| `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` | The ride is **taken away** and returns to `SEARCHING` for another Driver. The customer is told "Looking for another driver" |
| `IN_PROGRESS` | Continues. The Driver completes it; it is never cancelled for this reason |

- The release normally happens within moments of the change. Pressing **Start** before it has
  happened answers `403 DRIVER_NOT_ELIGIBLE` (reason in `errorSources`) and releases the ride.
- After a release, trip actions answer `403` and the ride is no longer the Driver's current ride.
- The Driver is put back online after a completed ride only if they were online before it **and** are
  still eligible.

Driver-app rules:

- On a `403` from a trip action, on `ride_status_updated` and on app resume, refetch the current ride.
  If it is gone, leave the trip screen and explain why, using
  `GET /api/v1/drivers/me/eligibility`.
- During an `IN_PROGRESS` trip, keep the trip actions available and show only a non-blocking banner
  ("New ride requests are paused until eligibility is restored").
- After completion, refetch eligibility before showing the online toggle.

See [shared-dispatch-integration.md](../08-driver-eligibility-management/shared-dispatch-integration.md).

## 6. Cancel

### `POST /api/v1/driver/rides/:rideId/cancel`

```json
{ "reason": "Vehicle problem", "note": "Optional" }
```

Allowed from `DRIVER_ASSIGNED`, `DRIVER_ARRIVING` and `DRIVER_ARRIVED` (and legacy `ACCEPTED`). A
trip already `IN_PROGRESS` is not driver-cancellable; it can end early only through an Admin
termination that a second Admin approves.
The legacy `POST /api/v1/rides/:id/cancel` also accepts a Driver participant. The response is the
cancelled ride with `cancelledByRole: "DRIVER"` and `cancellationReason`; internal `cancelledById`
and `cancellationNote` are not returned to Driver or Customer responses.

Assigned Driver can cancel before the trip starts. The ride becomes `CANCELLED`; promo released; Driver
returns online if eligible; customer notified.

## 7. Share

### `POST /api/v1/rides/:id/share`

Assigned Driver or customer. `201` returns `{ trackingToken, trackingUrl }`, 24-hour link.

## 8. Socket.IO

Join the ride room with `join_ride { rideId }`. Then:

- emit `driver_location_update { lat, lng, heading?, speed? }`;
- receive `new_chat_message` / emit `message`;
- receive `ride_status_updated`;
- customer receives `live_location`.

The REST location route is for storing location; the socket is for live streaming.

## 9. UI rules

- Do not show "Accept" unless the ride is `REQUESTED` and you are online/eligible.
- On accept failure, refresh nearby/assigned rides.
- Show the next status button only for the next valid transition.
- For `COMPLETED`, send actual distance/duration; the fare is server-computed.
- Do not let the Driver set `EMERGENCY`; that is SOS.
- After completion, do not show "online" until eligibility is rechecked.

## 10. Errors

| Status | Code | Cause |
|---|---|---|
| `403` | `DRIVER_NOT_ELIGIBLE` | Eligibility check failed |
| `403` | `FORBIDDEN` | Not the assigned Driver; ride not offered to you |
| `400` | `BAD_REQUEST` | Invalid transition, not available, already finished |
| `404` | `NOT_FOUND` | Ride/Driver profile missing |
| `409` | `CONFLICT` | Concurrent change / active ride |
| `422` | `VALIDATION_ERROR` | Bad status/numbers |
