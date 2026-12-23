# Part 13 - API Endpoints

All routes are under `/api/v1`. Responses use the shared envelope
`{ success, statusCode, message, data, meta? }`; errors use
`{ success:false, statusCode, message, code, errorSources }`.

## 1. Customer

| Method | Path | Purpose |
|---|---|---|
| POST | `/rides` | Create a ride (canonical Part 13 endpoint). |
| POST | `/rides/request` | Pre-Part-13 alias of the same creation service. |
| GET | `/rides` | Own ride history (`page`, `limit`, `status`). |
| GET | `/rides/:id` | Own ride details. |
| POST | `/rides/:id/cancel` | Cancel at a permitted stage. |
| GET | `/rides/:id/tracking` | Authorized last-known Driver location (Part 15 owns GPS history). |
| POST | `/rides/estimate` | Fare estimate (Part 16), unchanged. |
| POST | `/rides/:id/share` | 24-hour tracking token/link, unchanged. |

### `POST /rides`

Header: `Idempotency-Key` (optional but recommended; also accepted as body `idempotencyKey`).

```json
{
  "pickup": { "address": "Aeroporto de Lisboa", "lat": 38.7742, "lng": -9.1342 },
  "destination": { "address": "Gare do Oriente", "lat": 38.7678, "lng": -9.099 },
  "vehicleType": "Sedan",
  "vehicleCategory": "COMFORT",
  "passengerCount": 2,
  "customerInstructions": "Please wait at arrivals.",
  "paymentMethod": "CARD",
  "paymentMethodReference": "pm_123",
  "rideType": "STANDARD",
  "scheduledPickupAt": "2030-01-01T10:00:00Z",
  "serviceArea": "Lisbon"
}
```

The pre-Part-13 flat shape (`pickupAddress`, `pickupLat`, `pickupLng`, `dropoffAddress`,
`dropoffLat`, `dropoffLng`) is still accepted. `estimatedFare`, when supplied, must match the latest
cached estimate; when omitted, the backend asks Part 16 for a fresh estimate.

`201` response:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride requested successfully",
  "data": {
    "ride": { "id": "...", "rideReference": "RIDE-20261212-AB12CD34", "status": "REQUESTED" },
    "scheduled": false,
    "dispatchedDriverIds": [],
    "replayed": false
  }
}
```

`paymentMethod` is `CARD` (default) or `WALLET`; `CASH` is `422 RIDE_CASH_NOT_SUPPORTED`. No driver is
searched until the ride is paid (see [04 §1.1](./04-WORKFLOWS.md)), so `dispatchedDriverIds` is empty.

A replay returns `201` with the same ride and `Idempotent-Replay: true`. Replay is decided from the
stored idempotency record **before** a quote is resolved, so it still works after the Redis estimate
cache expires. Reusing the key with a different payload is `409 DUPLICATE_RIDE_REQUEST`.

## 2. Driver

| Method | Path | Purpose |
|---|---|---|
| GET | `/driver/rides/current` | Current assigned ride or `null`. |
| GET | `/driver/rides/history` | Assigned ride history (paginated). |
| POST | `/driver/rides/:rideId/arriving` | Driver starts travelling to pickup. |
| POST | `/driver/rides/:rideId/arrived` | Confirm arrival at pickup. |
| POST | `/driver/rides/:rideId/start` | Start the trip. |
| POST | `/driver/rides/:rideId/complete` | Complete the trip and snapshot the final fare. |
| POST | `/driver/rides/:rideId/cancel` | Cancel at a permitted stage. |
| PATCH | `/rides/:id/accept` | Accept a Dispatch offer (Part 14 offer, Part 13 assignment). |
| PATCH | `/rides/:id/status` | Pre-Part-13 status alias; maps to the same lifecycle operations. |
| PATCH | `/rides/location` | Driver heartbeat/location for dispatch, unchanged. |

Location body for arriving/arrived/start: optional `{ "lat": number, "lng": number }` (both or
neither). For `arrived`, the submitted point is validated against the ride pickup within
`RIDE_DRIVER_ARRIVAL_RADIUS_KM` (default 200 m). If no body is sent, the Driver's last recorded
location is used; if neither exists the request is `400 RIDE_ARRIVAL_LOCATION_REQUIRED`. A point
outside the radius is `400 RIDE_DRIVER_NOT_AT_PICKUP`.

Accepting a dispatch offer (`PATCH /rides/:id/accept`, compatibility adapter to the Part 14 Driver
offer flow) can never replace an existing active Driver:
a second Driver gets `409 RIDE_ALREADY_ASSIGNED`. Only the authorised Admin/Dispatch reassignment
flow may replace an assignment.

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

`complete` returns `{ ride, fareBreakdown, alreadyCompleted }`. A duplicate completion returns the
same ride with `alreadyCompleted: true`; it does not write history, an event, a payment or earnings.

Final inputs are bounded before `PricingService` runs: distance must be > 0 and <= 1,000 km, duration
> 0 and <= 1,440 minutes, and the value must not exceed `max(3x estimate, estimate + 10 km / 30 min)`.
Tolls are capped at EUR 200 and waiting time at 180 minutes. A violation is
`400 RIDE_FINAL_TELEMETRY_INVALID` and the ride stays `IN_PROGRESS`.

Customer and Driver ride responses exclude internal `cancelledById` and `cancellationNote` fields.
Admin ride responses retain them.

## 3. TVDE Operator

| Method | Path | Purpose |
|---|---|---|
| GET | `/operator/rides` | Rides belonging to the Operator. |
| GET | `/operator/rides/:rideId` | One of the Operator's rides. |

Requires an approved Operator. Customer contact details are absent and coordinates are rounded to
three decimals; `piiMasked: true` is returned.

## 4. Fleet Manager

| Method | Path | Purpose |
|---|---|---|
| GET | `/fleet-manager/rides` | Rides within the active Operator membership. |
| GET | `/fleet-manager/rides/:rideId` | One permitted ride. |

Requires an `ACTIVE` `OperatorMember` under an approved Operator and the `DRIVER_VIEW` permission.
The response is PII-masked exactly like the Operator response.

## 5. Admin / Super Admin

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/rides` | Search/filter platform rides. |
| GET | `/admin/rides/metrics` | Operational counters. |
| GET | `/admin/rides/:rideId` | Full ride details. |
| GET | `/admin/rides/:rideId/history` | Immutable status history. |
| POST | `/admin/rides/:rideId/cancel` | Authorized cancellation; `IN_PROGRESS` needs `exceptional`. |
| POST | `/admin/rides/:rideId/reassign` | Operational Driver reassignment. |
| PATCH | `/rides/:id/admin-cancel` | Pre-Part-13 admin cancellation alias. |

Admin list filters: `page`, `limit`, `status`, `rideReference`, `customerId`, `driverId`,
`operatorId`, `fromDate`, `toDate`, `search`, `userId`.

Exceptional cancellation body:

```json
{
  "reason": "Safety incident reported",
  "exceptional": true,
  "exceptionalApprovalReference": "CASE-2026-001",
  "note": "Approved by operations"
}
```

Reassignment body:

```json
{ "driverId": "<Driver user id>", "reason": "Operational reassignment" }
```

## 6. Socket.IO

`join_ride` accepts `{ "rideId": "..." }` (or a string). The server verifies the same resource-level
rules as REST: customer participant, assigned Driver, Admin/Super Admin, or the ride's Operator
(Fleet Managers also need `DRIVER_VIEW`). Live GPS updates remain Part 15.
