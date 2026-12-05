# Ride Management

## Navigation

- Module Purpose
- Panels That Use This Module
- Ride Statuses
- Ride ownership: which status you get
- Ride status transitions
- API Index and API Reference
- Side Effects, Related Modules and Frontend Implementation Notes

Related Documentation: Fare and Pricing, Recurring Rides, Real-time Communication (Socket.IO), Safety and SOS, Reviews and Ratings, Driver and KYC, Common Workflows.

## Module Purpose

Ride Management covers the life of a ride: finding drivers, requesting a ride, driver acceptance, progress updates, completion and cancellation. It is the core of the Customer and Driver panels.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Find nearby drivers, request an immediate or scheduled ride, list and open own rides, cancel, share a tracking link. |
| Driver Panel | Publish live location, accept a requested ride, move it to arrived, in progress and completed, cancel, list and open assigned rides, share a tracking link. |
| Admin Panel | List and open every ride, cancel any unfinished ride. |
| Super Admin Panel | Everything the Admin Panel can do. |
| TVDE Operator Panel, Fleet Manager Panel | No ride APIs. |

## Ride Statuses

| Status | Meaning |
|---|---|
| `SCHEDULED` | Booked for later. Not yet offered to drivers. |
| `REQUESTED` | Offered to nearby eligible drivers. No driver yet. |
| `ACCEPTED` | A driver accepted and is going to the pickup. |
| `DRIVER_ARRIVED` | The driver is at the pickup. |
| `IN_PROGRESS` | The trip has started. |
| `COMPLETED` | The trip is finished and billed. Final. |
| `CANCELLED` | Cancelled by the Customer, the Driver, an Admin or the system. Final. |
| `EMERGENCY` | An SOS alert was raised on the ride (see Safety and SOS). |

Other enums used here: `VehicleType` is `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle` or `PickupTruck`. `PaymentMethod` (`CASH`, `CARD`, `WALLET`) and `PaymentStatus` exist in the data model, but no ride endpoint accepts or returns a payment method. Not verified: how payment is collected.

## Ride ownership: which status you get

The ownership answer **differs per endpoint** (verified in `ride.service.ts`):

| Call | Another user's ride | Who is allowed on a ride |
|---|---|---|
| `GET /rides` | not listed (the list is already scoped) | Customer: own rides. Driver: rides assigned to them. Admin / Super Admin: all. Any other role: `403`. |
| `GET /rides/:id` | **`404 NOT_FOUND`**, exactly like a missing ride | Same scope as the list. |
| `POST /rides/:id/cancel` | **`403 FORBIDDEN`** ("You are not a participant in this ride.") | The ride's Customer **and the assigned Driver**. A missing ride is `404`; a finished or cancelled ride is `400`. |
| `POST /rides/:id/share` | **`403 FORBIDDEN`** (same message) | The ride's Customer and the assigned Driver. |
| `POST /safety/sos` with `rideId` | **`403 FORBIDDEN`** ("You can only raise an emergency on your own ride.") | The ride's Customer and the assigned Driver. A missing ride is `404`. |
| `PATCH /rides/:id/status` | **`403 FORBIDDEN`** ("You are not the assigned driver for this ride.") | Only the assigned Driver. |
| `POST /reviews` | **`403 FORBIDDEN`** ("You were not a participant in this ride.") | The ride's Customer and the assigned Driver, once the ride is `COMPLETED` (any other status is `400`). A missing ride is `404`. |
| `PATCH /rides/:id/accept` | n/a | A Driver, on a `REQUESTED` ride that has no driver yet (otherwise `400`). |
| `PATCH /rides/:id/admin-cancel` | n/a | Admin / Super Admin, any ride. |

So: **`404` hides the existence of a ride only on the two read calls** (list and get one); the write calls answer `403`. Handle both in the UI ("not found" / "not allowed").

## Ride status transitions

A ride moves only along these steps. Any other step is refused with `400 BAD_REQUEST` ("Invalid ride status transition: FROM → TO.").

| From | Allowed next statuses |
|---|---|
| `SCHEDULED` | `REQUESTED`, `CANCELLED` |
| `REQUESTED` | `ACCEPTED`, `CANCELLED` |
| `ACCEPTED` | `DRIVER_ARRIVED`, `CANCELLED`, `EMERGENCY` |
| `DRIVER_ARRIVED` | `IN_PROGRESS`, `CANCELLED`, `EMERGENCY` |
| `IN_PROGRESS` | `COMPLETED`, `CANCELLED`, `EMERGENCY` |
| `EMERGENCY` | `COMPLETED`, `CANCELLED` |
| `COMPLETED` | none (final) |
| `CANCELLED` | none (final) |

Who causes each step:

- `SCHEDULED` -> `REQUESTED`: the server, when it dispatches the scheduled ride (nobody calls an endpoint for this). If the server cannot dispatch it (for example the dispatch window passed, or the customer is still busy with another ride), it cancels the ride instead.
- `REQUESTED` -> `ACCEPTED`: a Driver, with `PATCH /rides/:id/accept`.
- `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`: the assigned Driver, with `PATCH /rides/:id/status`. That endpoint accepts only these three target statuses, one step at a time.
- `CANCELLED`: the ride's Customer or assigned Driver (`POST /rides/:id/cancel`), or an Admin (`PATCH /rides/:id/admin-cancel`, any unfinished ride).
- `EMERGENCY`: raised by `POST /safety/sos` with a `rideId` when the ride is in a status that allows it (`ACCEPTED`, `DRIVER_ARRIVED` or `IN_PROGRESS`); otherwise the alert is still created and `rideStatusUpdated` is `false`.

If the ride changed while your request was running, the update fails with `409 CONFLICT`: reload the ride and try again.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Find nearby drivers | POST | `/api/v1/rides/search` | Customer Panel |
| Request a ride | POST | `/api/v1/rides/request` | Customer Panel |
| List rides | GET | `/api/v1/rides` | Customer Panel, Driver Panel, Admin Panel, Super Admin Panel |
| Get one ride | GET | `/api/v1/rides/:id` | Customer Panel, Driver Panel, Admin Panel, Super Admin Panel |
| Cancel my ride | POST | `/api/v1/rides/:id/cancel` | Customer Panel, Driver Panel |
| Share my live ride | POST | `/api/v1/rides/:id/share` | Customer Panel, Driver Panel |
| Update my live location | PATCH | `/api/v1/rides/location` | Driver Panel |
| Accept a ride | PATCH | `/api/v1/rides/:id/accept` | Driver Panel |
| Update ride status | PATCH | `/api/v1/rides/:id/status` | Driver Panel |
| Cancel any ride | PATCH | `/api/v1/rides/:id/admin-cancel` | Admin Panel, Super Admin Panel |

## API Reference

### Find nearby drivers

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/search` |
| **Purpose** | Shows the Customer which eligible, online drivers are within 5 km of a pickup point (map preview before booking). |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Booking a ride › Find nearby drivers |

Returns eligible, online drivers within **5 km** of the pickup point (the database decides eligibility). It does not filter by vehicle type. An empty array is a valid answer.

**Request body**

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `pickupLat` | number | Yes | Between -90 and 90. |
| `pickupLng` | number | Yes | Between -180 and 180. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Nearby drivers retrieved successfully",
  "data": []
}
```

`data` is an array of driver profile records. Each item has the driver profile's own fields (for example `id`, `userId`, `averageRating`, `totalReviews`, `totalRides`, `isAvailable`, `currentLatitude`, `currentLongitude`), plus `user` (`firstName`, `lastName`) and `vehicle` (the driver's current vehicle record, or `null`). The items carry no distance.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Candidates come from the live driver positions (Redis geo index), within 5 km (`NEARBY_DRIVER_RADIUS_KM`). The database then decides eligibility, so a driver that is near but not eligible is not returned.
- This call does not filter by vehicle type; dispatch in *Request a ride* does.

**Frontend integration notes (recommendations)**

- Treat the list as a hint for the map, not a promise: availability can change before the ride is requested.
- Do not call it on every map movement; debounce it.

Related Documentation: API Error Handling.

### Request a ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/request` |
| **Purpose** | Books an immediate or scheduled ride and dispatches it to nearby eligible drivers. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Booking a ride › Request a ride |

Books a ride and dispatches nearby eligible drivers. `estimatedFare` must match the estimate for the same trip (call *Estimate fare* first, for the chosen `vehicleType`, and request within 5 minutes; see *Estimate fare*). Only one active ride per customer is allowed. Add `scheduledAt` (ISO date **more than 31 minutes** ahead) to schedule instead of dispatching now.

**Request body**

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffLat": 38.7742,
  "dropoffLng": -9.1342,
  "pickupAddress": "Praça do Comércio, Lisboa",
  "dropoffAddress": "Aeroporto de Lisboa",
  "vehicleType": "Sedan",
  "estimatedFare": 9.03
}
```

- `promoCode` (optional) must be the same one used in the estimate.
- `stops` (optional, max 5 `{address, lat, lng}`).
- `scheduledAt` (optional ISO 8601, **more than 31 minutes** in the future; an earlier time is a `422`, and the error message still says "30 minutes").

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `pickupLat`, `pickupLng` | number | Yes | Latitude -90..90, longitude -180..180. |
| `pickupAddress` | string | Yes | Not empty. |
| `dropoffLat`, `dropoffLng` | number | Yes | Same ranges as the pickup. |
| `dropoffAddress` | string | Yes | Not empty. |
| `vehicleType` | enum | Yes | One of `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck`. |
| `estimatedFare` | number | Yes | Zero or more. Must match the cached estimate (see business rules). |
| `promoCode` | string | No | Trimmed and upper-cased by the backend. Blank means no promo. Must be the code used in the estimate. |
| `stops` | array | No | At most 5 items of `{ address, lat, lng }`. |
| `scheduledAt` | ISO 8601 string (UTC, `Z`) | No | Must be more than 31 minutes in the future. A value with an offset such as `+01:00` is rejected. Makes the ride `SCHEDULED`. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride requested successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "status": "REQUESTED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "dropoffAddress": "Aeroporto de Lisboa",
      "vehicleType": "Sedan",
      "estimatedFare": 9.03
    },
    "scheduled": false,
    "dispatchedDriverIds": [
      "<driver user ids>"
    ]
  }
}
```

- `dispatchedDriverIds` lists the user ids of the drivers who were notified. **An empty array is not an error:** when no eligible driver is within 5 km the ride is still created with status `REQUESTED` and `dispatchedDriverIds: []`. Keep polling `GET /rides/:id` (or listen for ride updates) until a driver accepts or the customer cancels.
- A scheduled ride answers `message: "Ride scheduled successfully"` with `scheduled: true`, an extra `message` field, and `dispatchedDriverIds: []` (drivers are searched later, 30 minutes before pickup). The `ride` object has the fields listed under Get one ride plus the rest of the ride record.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | You already have an active ride. |
| 400 | `ESTIMATED_FARE_MISMATCH` | The estimated fare does not match the cached estimate (no estimate for this `vehicleType`, the estimate expired after 5 minutes, or the fare differs by more than 0.01). The same code is returned when the `promoCode` or the zone surcharges for the route differ from the estimate. Request a new estimate and retry. |
| 400 | `BAD_REQUEST` | The `promoCode` itself is not usable: invalid, inactive, expired, exhausted or already used, or the fare is below its minimum ride value. |
| 422 | `VALIDATION_ERROR` | Invalid coordinates / vehicle type / `scheduledAt` too soon. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 10 ride requests per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- Coordinates, non-empty addresses, the `vehicleType` enum, `estimatedFare >= 0`, at most 5 stops and the `scheduledAt` lead time are validated by the backend (`422 VALIDATION_ERROR`).
- The `scheduledAt` error text says "30 minutes", but the rule is **more than 31 minutes**.

**Business rules (backend)**

- The Customer must have a customer profile and no active ride (statuses `REQUESTED`, `ACCEPTED`, `DRIVER_ARRIVED`, `IN_PROGRESS`, `EMERGENCY`). A `SCHEDULED` ride does not count until it is dispatched. Otherwise `409 CONFLICT`.
- `estimatedFare` must equal the `grandTotal` of the cached estimate for the same `vehicleType` (tolerance 0.01), and the zone surcharges and promo of the route must match the estimate. Otherwise `400 ESTIMATED_FARE_MISMATCH`.
- A valid promo code is redeemed for the ride in the same transaction; cancelling the ride releases it.
- The backend computes `estimatedDistance` (km, 2 decimals) and `estimatedDuration` (minutes) from the route provider.
- Immediate rides start as `REQUESTED` and are offered to eligible drivers within 5 km. Scheduled rides start as `SCHEDULED` and are dispatched later by a background job.

**Side effects**

- Creates the ride (and its stops) and, with a promo, a promo redemption.
- Immediate ride: sends a `RIDE_REQUEST` notification (in-app, WebSocket and push) to each dispatched driver.
- Scheduled ride: queues a background job that dispatches the ride 30 minutes before `scheduledAt` (immediately, if that moment has passed). If it cannot be dispatched in time, the server cancels it and notifies the Customer.

**Frontend integration notes (recommendations)**

- Always call *Estimate fare* for the chosen `vehicleType` first and request within 5 minutes.
- After success, open the real-time connection and join the ride room (see Real-time Communication (Socket.IO)), then show a "looking for a driver" state.
- `dispatchedDriverIds: []` is not an error: keep the ride visible and let the Customer cancel.
- Disable the submit button while the request is running to avoid a duplicate `409`.

Related Documentation: API Error Handling.

### List rides

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides` |
| **Purpose** | Lists the rides the caller may see: a Customer's own rides, a Driver's assigned rides, or every ride for an Admin. |
| **Used by** | Customer Panel, Driver Panel, Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER`, `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100.; `status` (SCHEDULED \| REQUESTED \| ACCEPTED \| DRIVER_ARRIVED \| IN_PROGRESS \| COMPLETED \| CANCELLED \| EMERGENCY, optional) - Filter by ride status.; `userId` (string, optional) - Admins only: rides of one customer or driver user. Ignored for other roles. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Rides (shared) › List rides |

Scoped by role: a Customer sees their own rides, a Driver the rides they drive, an Admin / Super Admin every ride.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `page` | integer | No | 1 or more. Default 1. |
| `limit` | integer | No | 1 to 100. Default 20. |
| `status` | enum | No | A `RideStatus` value. |
| `userId` | string | No | Honoured for Admin and Super Admin only. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Rides retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "rides": [
      {
        "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
        "status": "REQUESTED",
        "pickupAddress": "Praça do Comércio, Lisboa",
        "dropoffAddress": "Aeroporto de Lisboa",
        "vehicleType": "Sedan",
        "estimatedFare": 9.03
      }
    ]
  }
}
```

Every role gets these ride fields: `id`, `status`, `vehicleClass`, `vehicleType`, `pickupAddress`, `pickupLatitude`, `pickupLongitude`, `dropoffAddress`, `dropoffLatitude`, `dropoffLongitude`, `estimatedFare`, `finalFare`, `estimatedDistance`, `estimatedDuration`, `distanceKm`, `durationMinutes`, `scheduledAt`, `requestedAt`, `acceptedAt`, `arrivedAt`, `startedAt`, `completedAt`, `cancelledAt`, `cancellationReason`, `createdAt`, `updatedAt`. The example above shows only some of them. `vehicleClass` on a ride is currently always `ECONOMY`: the server does not copy the class used in the fare estimate (see Estimate fare (see Fare and Pricing)) into the ride, so use `vehicleType` to tell rides apart. The rest depends on the caller's role:

| Caller | Extra fields |
|---|---|
| Customer | `driverProfile`: `averageRating`, `user` (`firstName`, `lastName`) and `vehicle` (`vehicleType`, `brand`, `model`, `color`, `licensePlate`). `driverProfile` is `null` until a driver accepts; `vehicle` is `null` when the driver has no current vehicle. |
| Driver | `customerProfile`: `averageRating` and `user` (`firstName`, `lastName`). |
| Admin / Super Admin | `customerProfile` and `driverProfile`, each with `id` and `user` (`id`, `firstName`, `lastName`, `email`, `phone`). `driverProfile` is `null` until a driver accepts. |

`GET /rides/:id` returns the same fields plus `stops[]` (`id`, `address`, `lat`, `lng`, `sequence`, `status`, ordered by `sequence`).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Role other than Customer / Driver / Admin. |
| 422 | `VALIDATION_ERROR` | Invalid `status` or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Scope is enforced by role (see Ride ownership: which status you get). Any other role gets `403`.
- Pagination uses `meta` (`page`, `limit`, `total`, `totalPage`).

**Frontend integration notes (recommendations)**

- Use `status` to build "Active", "History" and "Scheduled" tabs.
- Parse decimal fields as numbers before doing arithmetic; they may arrive as strings.

Related Documentation: API Error Handling.

### Get one ride

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides/:id` |
| **Purpose** | Loads one ride with its stops, for a ride-detail or live-tracking screen. |
| **Used by** | Customer Panel, Driver Panel, Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER`, `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the ride id (UUID string). The route does not validate its format: an unknown or malformed id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Rides (shared) › Get one ride |

One ride with its stops (`rideId`). Here (and in the list) a ride outside the caller's scope answers exactly like a missing one (`404`). The write calls on a ride answer differently, see Ride ownership.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride retrieved successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "status": "REQUESTED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "dropoffAddress": "Aeroporto de Lisboa",
      "vehicleType": "Sedan",
      "estimatedFare": 9.03,
      "stops": []
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride, or not yours. |
| 422 | `VALIDATION_ERROR` | `id` is not a UUID. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- A ride outside the caller's scope answers `404`, exactly like a missing ride.
- Soft-deleted rides are treated as missing.

**Frontend integration notes (recommendations)**

- Use this call to refresh state after a socket reconnect, a `409`, or when the app returns from the background.

Related Documentation: API Error Handling.

### Cancel my ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/:id/cancel` |
| **Purpose** | Lets the Customer, or the assigned Driver, cancel a ride that is not finished. |
| **Used by** | Customer Panel, Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER` |
| **Path parameters** | `id` - the ride id (UUID string). Not format-validated; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Rides (shared) › Cancel my ride |

The Customer or the assigned Driver cancels an unfinished ride (`rideId`) with a reason.

**Request body**

```json
{
  "reason": "Changed my plans"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `reason` | string | Yes | Not empty. No maximum length is set by the backend. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride cancelled successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "status": "CANCELLED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "dropoffAddress": "Aeroporto de Lisboa",
      "vehicleType": "Sedan",
      "estimatedFare": 9.03
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not a participant in this ride. |
| 400 | `BAD_REQUEST` | Ride is already completed or cancelled. |
| 422 | `VALIDATION_ERROR` | `reason` empty. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Only the ride's Customer or its assigned Driver may cancel (`403` for anyone else).
- A `COMPLETED` or `CANCELLED` ride answers `400 BAD_REQUEST`. The transition must also be allowed by the state machine (see Ride status transitions).
- If the ride changed during the request, `409 CONFLICT`: reload and retry.

**Side effects**

- Sets `status: CANCELLED`, `cancelledAt`, `cancellationReason` and resets the ride's promo discount to 0; a redeemed promo code is released.
- A Driver who was assigned goes back online only if still eligible.
- The other participant receives a `RIDE_CANCELLED` notification, and a `ride_status_updated` event is sent to the ride room.

**Frontend integration notes (recommendations)**

- Ask for a reason in a dialog; the field is mandatory.
- After success, leave the tracking screen and clear any local active-ride state.

Related Documentation: API Error Handling.

### Share my live ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/:id/share` |
| **Purpose** | Creates a time-limited tracking link the user can send to someone. |
| **Used by** | Customer Panel, Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER` |
| **Path parameters** | `id` - the ride id (UUID string). Not format-validated; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Rides (shared) › Share my live ride |

Creates a tracking link for an active ride (`rideId`). The link is valid for 24 hours. It does **not** notify emergency contacts and sends no SMS or e-mail: show the link to the user so they can share it, and use `POST /safety/sos` to alert the emergency contacts. No body.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ride shared successfully",
  "data": {
    "trackingToken": "<uuid>",
    "trackingUrl": "https://deligo.com/track/<uuid>"
  }
}
```

- `trackingToken` is a new random UUID on every call. It expires after 24 hours.
- `trackingUrl` is `https://deligo.com/track/` followed by the token.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not a participant in this ride. |
| 400 | `BAD_REQUEST` | Ride is already completed or cancelled. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Participants only (`403` otherwise). Not allowed on a `COMPLETED` or `CANCELLED` ride (`400`).
- The token lives 24 hours in Redis and a new one is created per call.

**Side effects**

- Stores the token in Redis. Sends nothing to anyone.

**Frontend integration notes (recommendations)**

- Open the native share sheet with `trackingUrl`.
- The URL host is a constant in the backend (`https://deligo.com/track`). Whether a public tracking page exists behind it is Not verified; confirm with the backend team before promising the feature.

Related Documentation: API Error Handling.

### Update my live location

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/location` |
| **Purpose** | Publishes the Driver's current position so Customers can discover the Driver for new rides. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Rides › Update my live location |

Publishes the Driver's position (used for dispatch discovery). Call periodically while online.

**Request body**

```json
{
  "lat": 38.7223,
  "lng": -9.1393
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `lat` | number | Yes | Between -90 and 90. |
| `lng` | number | Yes | Between -180 and 180. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Location updated successfully",
  "data": {
    "message": "Location updated successfully."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Latitude / longitude out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- The position is stored in the live driver index (Redis) used by *Find nearby drivers* and by dispatch, and also saved as `currentLatitude` / `currentLongitude` on the driver profile.
- It is the HTTP alternative to the socket event `driver_location_update`; the socket event only relays the position to ride rooms and does not update the index (see Real-time Communication (Socket.IO)).

**Frontend integration notes (recommendations)**

- While the Driver is online, send the position on a timer (for example every 5 to 10 seconds, a recommendation) and on significant movement.
- Stop when the Driver goes offline.

Related Documentation: API Error Handling.

### Accept a ride

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/accept` |
| **Purpose** | Lets an online, eligible Driver claim a `REQUESTED` ride. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | `id` - the ride id (UUID string). Not format-validated; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 03 - Driver Panel › Rides › Accept a ride |

Accepts a REQUESTED ride (`rideId`, created by a Customer). The Driver must be online and eligible. No body.

> **Accepting takes the Driver offline.** A successful accept sets `isAvailable` to `false` and records that the Driver was online. When the ride ends (completed or cancelled) the Driver goes back online **only if they are still eligible**. If eligibility was lost in the meantime, the Driver stays offline and must go online again, which runs the eligibility check again. Do not assume the Driver is online after a ride.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride accepted successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "customerId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
      "driverProfileId": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "vehicleClass": "ECONOMY",
      "vehicleType": "Sedan",
      "status": "ACCEPTED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "pickupLatitude": 38.7223,
      "pickupLongitude": -9.1393,
      "dropoffAddress": "Aeroporto de Lisboa",
      "dropoffLatitude": 38.7742,
      "dropoffLongitude": -9.1342,
      "estimatedFare": "27.79",
      "finalFare": null,
      "estimatedDistance": 7.81,
      "estimatedDuration": 16,
      "distanceKm": null,
      "durationMinutes": null,
      "scheduledAt": null,
      "requestedAt": "2026-12-03T09:00:00.000Z",
      "acceptedAt": "2026-12-03T09:00:30.000Z",
      "arrivedAt": null,
      "startedAt": null,
      "completedAt": null,
      "cancelledAt": null,
      "cancellationReason": null,
      "isDeleted": false,
      "deletedAt": null,
      "createdAt": "2026-12-03T09:00:00.000Z",
      "updatedAt": "2026-12-03T09:00:30.000Z",
      "zoneSurcharges": [
        {
          "amount": 5,
          "zoneId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
          "zoneName": "Lisbon Airport (LIS)"
        }
      ],
      "promoDiscount": "0",
      "promoCodeId": null
    }
  }
}
```

> **Note (verified against the code):** `data.ride` is the whole `Ride` row (no relations), now `status: "ACCEPTED"` with `driverProfileId` and `acceptedAt` set. **Decimal columns are serialised as strings** (`estimatedFare`, `finalFare`, `promoDiscount`: `"27.79"`); distances, durations, coordinates and `zoneSurcharges[].amount` are numbers. `finalFare`, `distanceKm`, `durationMinutes` and the later timestamps are `null` until the ride progresses. `vehicleClass` is the column default (`ECONOMY`) and is not derived from `vehicleType`: do not show it to users. To read the customer, fare breakdown or stops of the ride use `GET /rides/:id` (see Shared Resources).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 400 | `BAD_REQUEST` | You are not available, or the ride is no longer available. |
| 409 | `CONFLICT` | You already have an active ride. |
| 403 | `DRIVER_NOT_ELIGIBLE` | The Driver is not eligible (reason codes in `errorSources[].path`). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The Driver must have a driver profile and pass the eligibility check for this ride's `vehicleType` (see Driver and KYC), otherwise the request is refused and the denial is recorded.
- The Driver must be online (`isAvailable`). A second concurrent accept finds the Driver already offline and fails with `400`.
- The ride must still be `REQUESTED` and without a driver, otherwise `400 BAD_REQUEST` ("Ride is no longer available for acceptance.").
- A driver can have only one active ride (`409 CONFLICT`).

**Side effects**

- Ride becomes `ACCEPTED` with `driverProfileId` and `acceptedAt`.
- The Driver is set offline and flagged to resume online after the ride.
- The Customer receives a `RIDE_ACCEPTED` notification ("Driver found") and a `ride_status_updated` event.

**Frontend integration notes (recommendations)**

- Expect a race: several drivers receive the same request, and only one wins. Show a neutral "Ride no longer available" message on `400`.
- After success, join the ride room and start sending the location.

Related Documentation: API Error Handling.

### Update ride status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/status` |
| **Purpose** | Moves the assigned ride forward: arrived, started, completed. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | `id` - the ride id (UUID string). Not format-validated; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Rides › Update ride status |

Moves the assigned ride forward: ACCEPTED -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`. Call it once per step. Completion may carry the measured distance, duration, tolls and waiting time.

**Request body**

```json
{
  "status": "DRIVER_ARRIVED"
}
```

- `status`: DRIVER_ARRIVED | IN_PROGRESS | COMPLETED. The steps go in this order: DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED.
- For `COMPLETED` optionally: `finalDistanceKm`, `finalDurationMinutes`, `actualDistanceKm`, `actualDurationMinutes`, `tolls`, `waitingTimeMinutes`.

> **Always send the measured distance and duration with `COMPLETED`.** Send `actualDistanceKm` and `actualDurationMinutes` (or the `final...` fields). The server does not measure the trip itself: without a distance the fare is computed on **1 km**, and without a duration on **10 minutes** (`actual...` takes precedence over `final...`). The ride is completed and billed with that fare.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | Yes | `DRIVER_ARRIVED`, `IN_PROGRESS` or `COMPLETED`. |
| `finalDistanceKm` | number | No | Greater than 0. |
| `finalDurationMinutes` | integer | No | Greater than 0, whole number. |
| `actualDistanceKm` | number | No | Greater than 0. Wins over `finalDistanceKm` for the fare. |
| `actualDurationMinutes` | number | No | Greater than 0. Wins over `finalDurationMinutes` for the fare. |
| `tolls` | number | No | 0 or more. |
| `waitingTimeMinutes` | number | No | 0 or more. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride status updated successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "customerId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
      "driverProfileId": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "vehicleClass": "ECONOMY",
      "vehicleType": "Sedan",
      "status": "DRIVER_ARRIVED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "pickupLatitude": 38.7223,
      "pickupLongitude": -9.1393,
      "dropoffAddress": "Aeroporto de Lisboa",
      "dropoffLatitude": 38.7742,
      "dropoffLongitude": -9.1342,
      "estimatedFare": "27.79",
      "finalFare": null,
      "estimatedDistance": 7.81,
      "estimatedDuration": 16,
      "distanceKm": null,
      "durationMinutes": null,
      "scheduledAt": null,
      "requestedAt": "2026-12-03T09:00:00.000Z",
      "acceptedAt": "2026-12-03T09:00:30.000Z",
      "arrivedAt": "2026-12-03T09:05:00.000Z",
      "startedAt": null,
      "completedAt": null,
      "cancelledAt": null,
      "cancellationReason": null,
      "isDeleted": false,
      "deletedAt": null,
      "createdAt": "2026-12-03T09:00:00.000Z",
      "updatedAt": "2026-12-03T09:05:00.000Z",
      "zoneSurcharges": [
        {
          "amount": 5,
          "zoneId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
          "zoneName": "Lisbon Airport (LIS)"
        }
      ],
      "promoDiscount": "0",
      "promoCodeId": null
    },
    "fareBreakdown": null
  }
}
```

The example above is the answer to `DRIVER_ARRIVED` (and, with a different `status` and timestamp, to `IN_PROGRESS`). The answer to **`COMPLETED`** also carries the final fare:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride status updated successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "customerId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
      "driverProfileId": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "vehicleClass": "ECONOMY",
      "vehicleType": "Sedan",
      "status": "COMPLETED",
      "pickupAddress": "Praça do Comércio, Lisboa",
      "pickupLatitude": 38.7223,
      "pickupLongitude": -9.1393,
      "dropoffAddress": "Aeroporto de Lisboa",
      "dropoffLatitude": 38.7742,
      "dropoffLongitude": -9.1342,
      "estimatedFare": "27.79",
      "finalFare": "22.05",
      "estimatedDistance": 7.81,
      "estimatedDuration": 16,
      "distanceKm": 5.2,
      "durationMinutes": 14,
      "scheduledAt": null,
      "requestedAt": "2026-12-03T09:00:00.000Z",
      "acceptedAt": "2026-12-03T09:00:30.000Z",
      "arrivedAt": "2026-12-03T09:05:00.000Z",
      "startedAt": "2026-12-03T09:06:00.000Z",
      "completedAt": "2026-12-03T09:20:00.000Z",
      "cancelledAt": null,
      "cancellationReason": null,
      "isDeleted": false,
      "deletedAt": null,
      "createdAt": "2026-12-03T09:00:00.000Z",
      "updatedAt": "2026-12-03T09:20:00.000Z",
      "zoneSurcharges": [
        {
          "amount": 5,
          "zoneId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
          "zoneName": "Lisbon Airport (LIS)"
        }
      ],
      "promoDiscount": "0",
      "promoCodeId": null
    },
    "fareBreakdown": {
      "vehicleType": "Sedan",
      "vehicleClass": "COMFORT",
      "distanceKm": 5.2,
      "estimatedDurationMinutes": 14,
      "surgeMultiplier": 1,
      "baseFare": 3,
      "distanceFare": 10.4,
      "timeFare": 2.1,
      "subtotal": 15.5,
      "surgeAmount": 0,
      "serviceFee": 0.5,
      "taxAmount": 1.05,
      "zoneSurcharges": [
        {
          "amount": 5,
          "zoneId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
          "zoneName": "Lisbon Airport (LIS)"
        }
      ],
      "zoneSurchargeTotal": 5,
      "promoCode": null,
      "discountAmount": 0,
      "grandTotal": 22.05
    }
  }
}
```

> **Note (verified against the code):**
> - `data` is always `{ ride, fareBreakdown }`. `ride` is the whole `Ride` row after the change (same columns as in *Accept a ride*), and `ride.status` equals the status you sent.
> - `fareBreakdown` is `null` for `DRIVER_ARRIVED` and `IN_PROGRESS`. For `COMPLETED` it is the object shown (`FareBreakdown`): **all of its amounts are JSON numbers**, `zoneSurcharges` repeats the zone fees, `promoCode` / `discountAmount` reflect a redeemed promo code, and `grandTotal` equals `ride.finalFare`.
> - **Decimal columns of `ride` are strings** (`estimatedFare`, `finalFare`, `promoDiscount`); do not mix them with the numeric `fareBreakdown` values without parsing. On completion `ride.distanceKm` and `ride.durationMinutes` are replaced by the values used for the final fare (the measured values you sent, or the defaults 1 km / 10 min when none are sent).
> - `fareBreakdown.vehicleClass` comes from the pricing rule of the vehicle type; `ride.vehicleClass` is only the column default.
> - Allowed moves: `ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`. Anything else is `400 BAD_REQUEST` ("Invalid ride status transition"). `COMPLETED` also adds one ride to the Driver's and the Customer's totals, sends the receipt and puts the Driver back online if still eligible.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not the assigned driver for this ride. |
| 400 | `BAD_REQUEST` | Invalid status transition (`Invalid ride status transition: A → B.`). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only the assigned Driver may call it (`403` otherwise). The step must be allowed (`400` "Invalid ride status transition"); a concurrent change answers `409`.
- The fields after `status` are used only when `status` is `COMPLETED`. Without distance the fare uses 1 km; without duration, 10 minutes.
- The final fare uses the vehicle type's pricing rule, the zone surcharges saved with the ride, and the redeemed promo code, if any.

**Side effects**

- Sets the matching timestamp (`arrivedAt`, `startedAt` or `completedAt`).
- `COMPLETED`: stores `finalFare`, `distanceKm` and `durationMinutes`, updates the promo usage amount, adds one ride to the Driver's and Customer's totals, puts the Driver back online if still eligible, and e-mails and texts the receipt to the Customer.
- Every step notifies the Customer (`ride_status_updated` event and an in-app, WebSocket and push notification for arrived, started and completed).

**Frontend integration notes (recommendations)**

- Show one button for the next step only; do not let the Driver skip steps.
- Send measured distance and duration with `COMPLETED`.
- Refresh the Driver's online state after completion, because the Driver may have been left offline if eligibility was lost.

Related Documentation: API Error Handling.

### Cancel any ride

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/admin-cancel` |
| **Purpose** | Lets an Admin cancel any unfinished ride, for example during a support case. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the ride id (UUID). The route validates it as a UUID (`422` otherwise). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Rides › Cancel any ride |

Cancels a ride (`rideId`) that is not finished. The reason is recorded (5-500 characters).

**Request body**

```json
{
  "reason": "Cancelled by support after the customer called."
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `reason` | string | Yes | 5 to 500 characters. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride cancelled successfully",
  "data": {
    "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
    "status": "CANCELLED",
    "cancellationReason": "ADMIN_CANCELLED: Cancelled by support after the customer called.",
    "cancelledAt": "2026-12-03T09:20:00.000Z",
    "promoDiscount": "0"
  }
}
```

`data` is **the ride object itself**, not wrapped in `{ ride }` like the other ride endpoints (the customer and driver cancel returns `data.ride`). It is the full ride row (the same fields as the ride in Update ride status); the example shows some of them. The stored `cancellationReason` is your reason with the prefix `ADMIN_CANCELLED: `.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 409 | `CONFLICT` | The ride is already COMPLETED / CANCELLED. |
| 422 | `VALIDATION_ERROR` | Reason shorter than 5 characters. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- A ride that is already `COMPLETED` or `CANCELLED` answers `409 CONFLICT`.
- The stored reason is prefixed with `ADMIN_CANCELLED: `.

**Side effects**

- Sets the ride to `CANCELLED`, releases a redeemed promo, and puts the Driver back online if still eligible.
- Notifies the Customer and the assigned Driver ("Ride Cancelled by Support") and sends a `ride_status_updated` event with `updatedBy: ADMIN`.

**Frontend integration notes (recommendations)**

- Require a confirmation step; the action cannot be undone.

Related Documentation: API Error Handling.

## Side Effects

| Action | Side effect |
|---|---|
| Request a ride | Drivers within 5 km who are eligible get a `RIDE_REQUEST` notification. A scheduled ride is queued for dispatch 30 minutes before pickup. |
| Accept a ride | The Customer is notified (`RIDE_ACCEPTED`). The Driver goes offline and is flagged to resume after the ride. |
| Driver arrived, started, completed | The Customer is notified (`RIDE_UPDATE`). `ride_status_updated` is sent to the ride room. |
| Completed | Final fare is calculated and stored, ride totals go up, the receipt is e-mailed and texted, the Driver resumes online if still eligible. |
| Cancelled (any actor) | The other side is notified (`RIDE_CANCELLED`), the promo code is released, the Driver resumes online if still eligible. |

## Related Modules

- Fare and Pricing: the estimate that a ride request must match.
- Recurring Rides: profiles that create scheduled rides automatically.
- Promotions and Coupons: promo codes redeemed by a ride.
- Safety and SOS: raises the `EMERGENCY` status.
- Reviews and Ratings: rating a `COMPLETED` ride.
- Real-time Communication (Socket.IO): live status, location and chat.

## Frontend Implementation Notes

- Keep one source of truth for the active ride: load it with *List rides* (`status` filter) or *Get one ride* after sign-in, then keep it fresh with socket events.
- A user can have only one active ride, so a `409` on *Request a ride* usually means "open your current ride".
- Decimal money fields can arrive as strings (for example `estimatedFare`). Parse them before calculations. The `fareBreakdown` numbers from completion are JSON numbers.
- `vehicleClass` on a ride is always `ECONOMY` (the column default). Do not show it; use `vehicleType`.
- Handle `404` and `403` separately (see Ride ownership: which status you get).
