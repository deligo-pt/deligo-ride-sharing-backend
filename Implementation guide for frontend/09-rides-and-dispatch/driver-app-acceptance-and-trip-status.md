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

## 3. List/read assigned rides

### `GET /api/v1/rides`

Query: `page?`, `limit?`, `status?`. Driver sees rides where `driverProfile.userId` is the caller.

### `GET /api/v1/rides/:id`

Driver sees only an assigned ride. `200` returns `data.ride` with customer name/average rating.
Another Driver's ride is `404`.

## 4. Accept a ride

### `PATCH /api/v1/rides/:id/accept`

No body. Driver must be online, eligible for the ride's vehicle type, and among the Drivers this ride
was offered to.

`200` returns `data.ride` with `status: "ACCEPTED"`.

The server:

- re-runs the authoritative eligibility check;
- marks the Driver unavailable (`isAvailable: false`, `resumeOnlineAfterRide: true`);
- claims the ride only if it is still `REQUESTED` and has no Driver;
- notifies the customer.

Errors:

| Status | Cause |
|---|---|
| `400` | Driver not available / ride no longer available |
| `403` | Not eligible (`DRIVER_NOT_ELIGIBLE`), or `FORBIDDEN` `This ride was not offered to you.` |
| `404` | Ride/Driver profile missing |
| `409` | Driver already has an active ride |

## 5. Update trip status

### `PATCH /api/v1/rides/:id/status`

```json
{
  "status": "DRIVER_ARRIVED"
}
```

```json
{
  "status": "IN_PROGRESS"
}
```

```json
{
  "status": "COMPLETED",
  "actualDistanceKm": 3.6,
  "actualDurationMinutes": 15,
  "tolls": 0,
  "waitingTimeMinutes": 2
}
```

Allowed `status`: `DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`.

Transitions:

`ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`.

`200` for non-completion:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride status updated successfully",
  "data": {
    "ride": {},
    "fareBreakdown": null
  }
}
```

`200` for completion includes `fareBreakdown`.

Rules:

- Only the assigned Driver can update.
- Invalid transition is `400`.
- A concurrent change is `409`.
- On completion, the final fare is calculated, promo usage is updated, Driver/customer ride counts
  increment, and the Driver returns online only if still eligible and was online before the ride.
- A receipt is generated and sent.

### Eligibility changes during a ride (Part 10)

An eligibility restriction only blocks **new** dispatch. It never cancels an active ride:

- `ACCEPTED` / `DRIVER_ARRIVED` / `IN_PROGRESS` / `EMERGENCY` continue normally;
- the Driver finishes the ride and then stays offline;
- the Driver is put back online after completion only if they were online before the ride **and** are
  still eligible.

Driver-app rules:

- Keep the trip actions available; do not overlay a "blocked" wall on an active ride.
- Show a non-blocking banner ("New ride requests are paused until eligibility is restored").
- After completion, refetch `GET /api/v1/drivers/me/eligibility` before showing the online toggle.
- If not eligible, show the reason screen; if eligible but offline, show Go Online (restoration does
  not auto-online).

See [shared-dispatch-integration.md](../08-driver-eligibility-management/shared-dispatch-integration.md).

## 6. Cancel

### `POST /api/v1/rides/:id/cancel`

```json
{ "reason": "Vehicle problem" }
```

Assigned Driver can cancel before completion. The ride becomes `CANCELLED`; promo released; Driver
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
