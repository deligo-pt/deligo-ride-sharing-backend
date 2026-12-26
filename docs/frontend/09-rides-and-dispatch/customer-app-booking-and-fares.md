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

## 2. Create a ride

> **Prepaid only (breaking change).** Cash is not accepted, and a ride is not offered to any Driver
> until it is paid. Booking is now two steps: **create the ride, then pay for it.**


### `POST /api/v1/rides`

Canonical Part 13 endpoint. Send `Idempotency-Key` (8-128 chars). The legacy
`POST /api/v1/rides/request` calls the same service and is still accepted.

```json
{
  "pickup": { "address": "Rua Augusta 1, Lisboa", "lat": 38.7223, "lng": -9.1393 },
  "destination": { "address": "Av. da Liberdade 10, Lisboa", "lat": 38.7369, "lng": -9.1421 },
  "vehicleType": "Sedan",
  "vehicleCategory": "COMFORT",
  "passengerCount": 2,
  "customerInstructions": "Please wait at the door.",
  "paymentMethod": "CARD",
  "estimatedFare": 9.58,
  "promoCode": "WELCOME20",
  "stops": [],
  "scheduledPickupAt": "2026-12-10T18:00:00Z",
  "serviceArea": "Lisbon"
}
```

| Field | Required | Rule |
|---|---|---|
| `pickup` / `destination` | Yes | `{ address, lat, lng, placeReference?, metadata? }`; the flat pre-Part-13 fields also work. Place reference and metadata are persisted and returned. |
| `vehicleType` or `vehicleCategory` | Yes | Enum; category defaults to a representative type |
| `passengerCount` | No | `1..8` and within the category capacity (default 1) |
| `customerInstructions` | No | Max 1000 chars |
| `paymentMethod` | No | `CARD` (default) or `WALLET`. `CASH` is `422 RIDE_CASH_NOT_SUPPORTED` |
| `paymentMethodReference` | No | Not needed: the card is charged through `POST /payments` |
| `estimatedFare` | No | If sent, must match the latest cached estimate |
| `promoCode` | No | Must match the estimate's promo |
| `stops` | No | Max 5 |
| `scheduledPickupAt` | No | ISO; at least 31 minutes ahead |
| `serviceArea` | No | Must be in the platform allow-list when configured |

Coordinates must be in range and pickup/destination must differ by at least 50 m.

An immediate ride is created in `REQUESTED` and stays there until it is paid. `data` holds `ride`,
`scheduled`, `dispatchedDriverIds` (now always empty) and `paymentRequired` (`false` only when a
promotion covers the whole fare; the search then starts without a payment).

`201`, immediate ride:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride requested successfully",
  "data": {
    "ride": {
      "id": "r1...",
      "rideReference": "RIDE-20261210-AB12CD34",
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
    "dispatchedDriverIds": []
  }
}
```

A replay of the same key + payload returns the same ride and adds the response **header**
`Idempotent-Replay: true` (exposed to browsers by CORS). Nothing in the body marks a replay. Reusing the key for a different payload is `409 DUPLICATE_RIDE_REQUEST`. The replay
is decided before a new quote is resolved, so it still works after the fare-estimate cache expires.

Scheduled ride: `scheduled: true`, `ride.status: "SCHEDULED"`, `dispatchedDriverIds: []`, and the
message names the pickup time. Driver search begins 30 minutes before pickup, if the ride is paid.

### Pay for the ride

Right after `201` with `paymentRequired: true`, pay the estimated fare
([native Stripe flow](../19-payment-management/README.md#1a-native-stripe-integration)), then wait
for the status to change.

| Method | Call |
|---|---|
| Card | [`POST /api/v1/payments`](../19-payment-management/README.md#2-customer-payment-creation) with the `rideId` and an `Idempotency-Key` |
| Wallet (full or split) | [`POST /api/v1/wallet/payments`](../20-wallet-and-transaction-management/README.md#3-pay-a-ride-from-the-wallet) with the `rideId` |

- The search starts when the payment is `AUTHORIZED` or `SUCCEEDED`, normally within a few seconds.
  Then `ride.status` is `SEARCHING` and a "Payment received" notification is sent. Do not rely on a
  socket event alone: re-read `GET /rides/:id`.
- While the payment is `REQUIRES_ACTION` or `PROCESSING`, keep the ride on a "Confirming payment"
  screen and finish the provider step.
- A ride left unpaid for the payment window (server setting, 5 minutes by default) is cancelled with
  a `cancellationReason` starting `PAYMENT_NOT_RECEIVED`. A payment still in progress holds it open.
- A wallet ride that is not paid through `POST /wallet/payments` is cancelled the same way; choosing
  `paymentMethod: "WALLET"` at booking does not debit the wallet by itself.
- An unpaid ride counts as the customer's active ride: offer "Pay now" or "Cancel", not a new booking.
- **Scheduled rides** can be paid any time while `SCHEDULED`. If still unpaid when the search would
  start, the ride moves to `REQUESTED` and the payment window starts then.

### Refunds

A paid ride that is `CANCELLED`, `EXPIRED` or `NO_DRIVER_FOUND` before the trip started is refunded
**automatically**, the way it was paid, without the cancellation fee if there is one. The app calls
nothing.

| Paid with | What the customer sees |
|---|---|
| Card, collected | Payment goes `REFUND_PENDING` then `REFUNDED` |
| Card, only authorized | Payment becomes `CANCELLED`; nothing was charged |
| Wallet | A `REFUND` wallet transaction; payment `REFUNDED` |
| Split | Wallet part returned or released to the wallet, card part to the card |

Show "Refund started" and read `GET /refunds` for its status; bank timing depends on the provider. A ride
whose trip had started is **not** refunded automatically: say that support will review it. See
[Cancellation & Refunds](../23-cancellation-and-refunds/README.md).

Errors:

- `409 DUPLICATE_RIDE_REQUEST` if the customer already has an active ride or reuses a key with a
  different payload.
- `400 ESTIMATED_FARE_MISMATCH` if the fare/promo/surcharges do not match the latest estimate.
- `400 INVALID_DESTINATION` for identical/too-close points; `422` for invalid coordinates or capacity.
- `400 RIDE_SERVICE_AREA_UNAVAILABLE` / `PAYMENT_METHOD_REQUIRED`, `409 PAYMENT_NOT_READY`.
- `422 RIDE_CASH_NOT_SUPPORTED` for `paymentMethod: "CASH"`.
- `404 RIDE_NOT_FOUND` (or a customer-profile 404) when the profile is missing.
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

Returns `data.ride` with `stops[]` ordered by sequence. Another customer's ride is `404
RIDE_NOT_FOUND`.

### `GET /api/v1/rides/:id/tracking`

Customer-only, own active ride. Returns the last-known authorized Driver location. GPS history is
not available yet; the live stream is in [section 6](#6-live-location).

```json
{
  "rideId": "r1...",
  "rideReference": "RIDE-20261210-AB12CD34",
  "status": "DRIVER_ARRIVING",
  "available": true,
  "driver": { "id": "d1...", "firstName": "Ana", "lastName": "Silva", "averageRating": 4.8 },
  "location": { "lat": 38.7231, "lng": -9.1401 }
}
```

When no Driver/location is available, `available` is `false`, `driver`/`location` are `null`.

## 4. Cancel

### `POST /api/v1/rides/:id/cancel`

```json
{ "reasonCode": "CHANGE_OF_PLANS", "reason": "Optional text", "note": "Optional detail" }
```

`reasonCode` or `reason` (max 500) is required; the codes, the fee preview and the 202 answer of a
cancellation that waits for approval are in
[Cancellation & Refunds](../23-cancellation-and-refunds/README.md#2-cancel-a-ride). Customer or assigned Driver. Completed -> `409 RIDE_ALREADY_COMPLETED`;
a stage that is not cancellable -> `403 RIDE_CANCELLATION_NOT_ALLOWED`. An `IN_PROGRESS` ride cannot be
cancelled from the app; only an Admin termination approved by a second Admin ends it early. Before the
trip starts, an assigned ride can also return to `SEARCHING` (the Driver is no longer eligible): show
"Looking for another driver". A duplicate cancellation returns the existing
cancelled ride without overwriting the reason. The promo is released, the assignment is closed and
the other party is notified.

`200` returns `data.pendingApproval: false` and `data.ride` with `status: "CANCELLED"`, `cancelledByRole`, `cancellationReason`,
`cancelledAt` and the optional `cancellationFeeReference`. Internal `cancelledById` and
`cancellationNote` are deliberately absent from Customer/Driver responses; never expect or display
them. Outstanding offers are withdrawn and offered Drivers are notified.

### Suspended customers

A Customer whose account is suspended may still cancel a ride that has not started, but only with the
access token the app **already holds**, until it expires (15 minutes at most). This applies to
`POST /api/v1/rides/:id/cancel` and nothing else: every other protected route answers `401`, and token
refresh fails. So when a signed-in customer starts getting `401` and refresh fails while a ride is
waiting for its trip to start, keep the access token long enough to offer one "Cancel ride" call
before clearing the session. After the token expires, the customer must contact support.

### During an emergency

After an SOS the ride is `EMERGENCY` and cancel answers `403 RIDE_CANCELLATION_NOT_ALLOWED`. No
`ride_status_updated` is sent when it starts, so refetch the ride after an SOS and after a refused
action. See [emergency rides](shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).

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

The token lasts 24 hours.

> **The link does not work yet.** This backend has no route that reads the token, and the
> `https://deligo.com/track/` base is hardcoded. Do not offer "Share trip" unless another service
> is confirmed to serve that URL.

## 6. Live location

Send `join_ride { rideId }`, then listen for `live_location`
(`{ driverId, lat, lng, heading, speed, timestamp }`; `driverId` is the `DriverProfile` id). It is
relayed from the Driver app's `driver_location_update` socket event and is not replayed: read
`GET /api/v1/rides/:id/tracking` for the last stored position when the screen opens.

## 7. UI rules

- Show the estimate list before requesting; keep the selected breakdown.
- Do not recompute the fare; use `grandTotal` and send it back.
- Disable Request while a request is in flight.
- Poll or subscribe: use `ride_status_updated` Socket.IO event plus `GET /rides/:id`.
- Do not show "Driver found" until `status: DRIVER_ASSIGNED` (legacy rows may say `ACCEPTED`).
- On `409`, reload the active ride list.
