# Customer App: Booking and Fares

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Estimate a fare

### `POST /api/v1/rides/estimate`

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffLat": 38.7369,
  "dropoffLng": -9.1421,
  "vehicleType": "Sedan",
  "promoCode": "WELCOME20",
  "stops": [
    { "address": "Rua Augusta 10", "lat": 38.725, "lng": -9.14 }
  ]
}
```

`vehicleType` optional; if omitted, estimates for every configured type are returned. `stops` max 5.
Coordinates must be numeric and in range. `promoCode` optional.

`200` `data` is an array of fare breakdowns:

```json
[
  {
    "vehicleType": "Sedan",
    "vehicleClass": "COMFORT",
    "distanceKm": 3.42,
    "estimatedDurationMinutes": 14,
    "surgeMultiplier": 1,
    "baseFare": 2.5,
    "distanceFare": 3.42,
    "timeFare": 2.8,
    "subtotal": 8.72,
    "surgeAmount": 0,
    "serviceFee": 0.5,
    "taxAmount": 1.06,
    "zoneSurcharges": [
      { "zoneId": "z1...", "zoneName": "Baixa", "amount": 0.5 }
    ],
    "zoneSurchargeTotal": 0.5,
    "promoCode": "WELCOME20",
    "discountAmount": 1.2,
    "grandTotal": 9.58
  }
]
```

The latest estimate is cached for 5 minutes per customer. Requesting a ride must use the matching
`vehicleType` and `estimatedFare` from this cache.

### Nearby drivers

`POST /api/v1/rides/search`

```json
{ "pickupLat": 38.7223, "pickupLng": -9.1393 }
```

`200` returns only the fields below. Nothing else about a Driver or Vehicle is sent.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Nearby drivers retrieved successfully",
  "data": [
    {
      "userId": "u1...",
      "averageRating": 4.8,
      "currentLatitude": 38.7231,
      "currentLongitude": -9.1401,
      "user": { "firstName": "Ana", "lastName": "Silva" },
      "vehicle": {
        "brand": "Toyota",
        "model": "Corolla",
        "color": "White",
        "licensePlate": "AA-00-BB",
        "vehicleType": "Sedan",
        "vehicleClass": null
      },
      "distanceKm": 0.11
    }
  ]
}
```

`distanceKm` is a straight line from the pickup and is `null` if the Driver has no stored
coordinates.

## 2. Request a ride

### `POST /api/v1/rides/request`

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "pickupAddress": "Rua Augusta 1, Lisboa",
  "dropoffLat": 38.7369,
  "dropoffLng": -9.1421,
  "dropoffAddress": "Av. da Liberdade 10, Lisboa",
  "vehicleType": "Sedan",
  "estimatedFare": 9.58,
  "promoCode": "WELCOME20",
  "stops": [],
  "scheduledAt": "2026-12-10T18:00:00Z"
}
```

| Field | Required | Rule |
|---|---|---|
| `pickupLat`, `pickupLng`, `dropoffLat`, `dropoffLng` | Yes | Numeric ranges |
| `pickupAddress`, `dropoffAddress` | Yes | Non-empty |
| `vehicleType` | Yes | Vehicle type enum |
| `estimatedFare` | Yes | Non-negative; must match latest estimate |
| `promoCode` | No | Must match the estimate's promo |
| `stops` | No | Max 5 |
| `scheduledAt` | No | ISO; more than 30 minutes in future (the validator requires 31+ minutes) |

`scheduledAt` creates `SCHEDULED`; otherwise `REQUESTED` and nearby eligible Drivers are notified.

`201`, immediate ride:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride requested successfully",
  "data": {
    "ride": {
      "id": "r1...",
      "status": "REQUESTED",
      "pickupAddress": "Rua Augusta 1, Lisboa",
      "dropoffAddress": "Av. da Liberdade 10, Lisboa",
      "vehicleType": "Sedan",
      "estimatedFare": 9.58,
      "estimatedDistance": 3.42,
      "estimatedDuration": 14,
      "scheduledAt": null,
      "requestedAt": "2026-12-10T09:00:00.000Z"
    },
    "scheduled": false,
    "dispatchedDriverIds": ["u9..."]
  }
}
```

Scheduled ride: `scheduled: true`, `ride.status: "SCHEDULED"`, `dispatchedDriverIds: []`, and the
message names `scheduledAt`. Driver search begins 30 minutes before pickup.

`dispatchedDriverIds` only contains Drivers who passed the final live eligibility check at send time.
It can be empty even when Drivers appear nearby: no eligible Driver was found. That is a normal
"looking for a driver" state for the customer, not an error. A candidate who becomes ineligible after
discovery is skipped and dispatch continues.

Errors:

- `409 CONFLICT` if the customer already has an active ride.
- `400 ESTIMATED_FARE_MISMATCH` if the fare/promo/surcharges do not match the latest estimate.
- `404 NOT_FOUND` if the customer profile is missing.
- `429` if the ride rate limit is exceeded.

## 3. List and read rides

### `GET /api/v1/rides`

Query: `page?`, `limit?` (max 100), `status?`. The customer sees only their rides.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Rides retrieved successfully",
  "data": { "rides": [] },
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPage": 1 }
}
```

### `GET /api/v1/rides/:id`

Returns `data.ride` with `stops[]` ordered by sequence. Another customer's ride is `404`.

## 4. Cancel

### `POST /api/v1/rides/:id/cancel`

```json
{ "reason": "Changed my plans" }
```

`reason` required, non-empty. Customer or assigned Driver. Completed/cancelled -> `400`. A valid
transition is required. The promo redemption is released. The other party is notified.

`200` returns `data.ride`.

## 5. Share a ride

### `POST /api/v1/rides/:id/share`

Customer or assigned Driver. Not for completed/cancelled rides.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride shared successfully",
  "data": {
    "trackingToken": "0f8f...",
    "trackingUrl": "https://deligo.com/track/0f8f..."
  }
}
```

The token lasts 24 hours. It is a public tracking link, not a replacement for the authenticated ride
detail.

## 6. Live location

The Driver emits `driver_location_update` over Socket.IO after joining the ride room; the customer
receives `live_location`. The REST route `PATCH /api/v1/rides/location` is Driver-only and updates
the stored location.

## 7. UI rules

- Show the estimate list before requesting; keep the selected breakdown.
- Do not recompute the fare; use `grandTotal` and send it back.
- Disable Request while a request is in flight.
- Poll or subscribe: use `ride_status_updated` Socket.IO event plus `GET /rides/:id`.
- Do not show "Driver found" until `status: ACCEPTED`.
- On `409`, reload the active ride list.
