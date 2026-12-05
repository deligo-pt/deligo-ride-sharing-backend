# Shared Resources

APIs used by more than one panel. Each has **one** entry here and one request in the Postman folder **08 - Shared Resources**. The tables below say which role may call what.

| Area | Customer | Driver | Operator | Fleet Manager | Admin / Super Admin |
|---|---|---|---|---|---|
| Profile (`GET /profile/me`) | yes | yes | yes | yes | yes |
| Push token (`PATCH /users/fcm-token`) | yes | yes | yes | yes | yes |
| Rides: list / get | own rides | own rides | no | no | all rides |
| Rides: cancel, share | yes | yes | no | no | no (admins use *Cancel any ride*) |
| SOS (`POST /safety/sos`) | yes | yes | no | no | no |
| Reviews: create | yes | yes | no | no | no |
| Reviews about me | yes | yes | yes | yes | yes |
| Support: tickets, emergency contacts | yes | yes | yes | yes | yes (admins see all tickets) |
| Notifications | yes | yes | yes | yes | yes |
| Upload | yes | yes | yes | yes | yes |

Notes for frontend developers:

- **Ride ownership is not answered the same way everywhere.** Only the two read calls (`GET /rides` and `GET /rides/:id`) hide someone else's ride: the list leaves it out and `GET /rides/:id` answers `404`. Cancel, share, SOS, review and status update on it answer `403`. See [Ride ownership: which status you get](#ride-ownership-which-status-you-get).
- **Uploads are a two-step flow:** upload the file, take `data.url` from the response, then send that URL in the business request (KYC documents, vehicle photos, Operator documents, avatar). Every business endpoint checks that the URL came from *our* storage, but only some also check the **folder**, so pass `folder` correctly. Folder **enforced** (a URL from another folder is refused with `422`): KYC documents (`kyc-documents`), vehicle photos (`vehicle-photos`), vehicle registration and insurance documents (`vehicle-documents`) and the profile avatar (`avatars`). Folder **not enforced**: the Operator onboarding endpoints (`photoUrl`, the document URLs and `signatureUrl`) accept any URL from our storage; upload those files with `fleet-documents` as advice. The other folder, `support-attachments`, is not checked by any endpoint. Accepted types: JPEG, PNG, WEBP, PDF; max 10 MB per file; at most 30 uploads per minute. Do **not** set the `Content-Type` header yourself for `multipart/form-data`: the browser adds the boundary.
- Notifications are paginated with `data.pagination` (see the [README](README.md#pagination-conventions-they-are-not-uniform)), and `data.unreadCount` is the badge value.
- Support: there is no endpoint to delete an emergency contact or to list a single ticket by id yet.

### Ride ownership: which status you get

The ownership answer **differs per endpoint** (verified in `ride.service.ts` and on a live run with a second customer):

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

### Ride status transitions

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

# API reference

### Health check

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/health` |
| **Authentication** | Public (no access token) |
| **Permission** | None (public) |
| **Headers** | None |
| **Query parameters** | None |
| **Postman** | 00 - Getting Started › Health check |

Is the server up? **Not under `/api/v1`**: it uses `serverUrl` (for example `http://localhost:5000`). Run this first.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Service is healthy",
  "data": {
    "status": "ok",
    "environment": "development",
    "timestamp": "2026-12-03T09:00:00.000Z",
    "uptime": 1234.5
  }
}
```

### API root

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1` |
| **Authentication** | Public (no access token) |
| **Permission** | None (public) |
| **Headers** | None |
| **Query parameters** | None |
| **Postman** | 00 - Getting Started › API root |

Confirms that the `baseUrl` (`.../api/v1`) is correct.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride-Sharing API v1 is running",
  "data": {
    "message": "Ride-Sharing API v1 is running 🚀"
  }
}
```

### Get my profile

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/profile/me` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Profile and push token › Get my profile |

The signed-in account's profile. `profile` is the Customer or Driver profile; for every other role it is `null`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "<uuid>",
    "email": "user@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "en",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": null,
      "workAddress": null,
      "emergencyContactNumber": null
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `PROFILE_NOT_FOUND` | The account no longer exists. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Save my push (FCM) token

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/fcm-token` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Profile and push token › Save my push (FCM) token |

Registers this device for push notifications. A token belongs to one account: saving it moves it from any other account.

**Request body**

```json
{
  "fcmToken": "example-fcm-device-token"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "FCM token saved successfully",
  "data": {
    "message": "FCM token saved successfully."
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | `fcmToken` empty. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List rides

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER`, `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100.<br>`status` (SCHEDULED \| REQUESTED \| ACCEPTED \| DRIVER_ARRIVED \| IN_PROGRESS \| COMPLETED \| CANCELLED \| EMERGENCY, optional) - Filter by ride status.<br>`userId` (string, optional) - Admins only: rides of one customer or driver user. Ignored for other roles. |
| **Postman** | 08 - Shared Resources › Rides (shared) › List rides |

Scoped by role: a Customer sees their own rides, a Driver the rides they drive, an Admin / Super Admin every ride. Saves the first ride's id as `rideId` when you have none.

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
        "estimatedFare": 8.75
      }
    ]
  }
}
```

Every role gets these ride fields: `id`, `status`, `vehicleClass`, `vehicleType`, `pickupAddress`, `pickupLatitude`, `pickupLongitude`, `dropoffAddress`, `dropoffLatitude`, `dropoffLongitude`, `estimatedFare`, `finalFare`, `estimatedDistance`, `estimatedDuration`, `distanceKm`, `durationMinutes`, `scheduledAt`, `requestedAt`, `acceptedAt`, `arrivedAt`, `startedAt`, `completedAt`, `cancelledAt`, `cancellationReason`, `createdAt`, `updatedAt`. The example above shows only some of them. `vehicleClass` on a ride is currently always `ECONOMY`: the server does not copy the class used in the fare estimate (see [Estimate fare](CUSTOMER.md#estimate-fare)) into the ride, so use `vehicleType` to tell rides apart. The rest depends on the caller's role:

| Caller | Extra fields |
|---|---|
| Customer | `driverProfile`: `averageRating`, `user` (`firstName`, `lastName`) and `vehicle` (`vehicleType`, `brand`, `model`, `color`, `licensePlate`). `driverProfile` is `null` until a driver accepts; `vehicle` is `null` when the driver has no current vehicle. |
| Driver | `customerProfile`: `averageRating` and `user` (`firstName`, `lastName`). |
| Admin / Super Admin | `customerProfile` and `driverProfile`, each with `id` and `user` (`id`, `firstName`, `lastName`, `email`, `phone`). `driverProfile` is `null` until a driver accepts. |

`GET /rides/:id` returns the same fields plus `stops[]` (`id`, `address`, `lat`, `lng`, `sequence`, `status`, ordered by `sequence`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Role other than Customer / Driver / Admin. |
| 422 | `VALIDATION_ERROR` | Invalid `status` or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Get one ride

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides/:id` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER`, `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Rides (shared) › Get one ride |

One ride with its stops (`rideId`). Here (and in the list) a ride outside the caller's scope answers exactly like a missing one (`404`). The write calls on a ride answer differently, see [Ride ownership](#ride-ownership-which-status-you-get).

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
      "estimatedFare": 8.75,
      "stops": []
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride, or not yours. |
| 422 | `VALIDATION_ERROR` | `id` is not a UUID. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Cancel my ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/:id/cancel` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Rides (shared) › Cancel my ride |

The Customer or the assigned Driver cancels an unfinished ride (`rideId`) with a reason.

**Request body**

```json
{
  "reason": "Changed my plans"
}
```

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
      "estimatedFare": 8.75
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not a participant in this ride. |
| 400 | `BAD_REQUEST` | Ride is already completed or cancelled. |
| 422 | `VALIDATION_ERROR` | `reason` empty. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Share my live ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/:id/share` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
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

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not a participant in this ride. |
| 400 | `BAD_REQUEST` | Ride is already completed or cancelled. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Trigger an SOS alert

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/safety/sos` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Safety (SOS) › Trigger an SOS alert |

**Raises a real emergency alert**: admins are notified live and an SMS goes to your saved emergency contacts (blocked/disabled in a local test setup). Add `rideId` to also move the ride to EMERGENCY. Use only against a local backend. Saves `alertId`.

**Request body**

```json
{
  "lat": 38.7223,
  "lng": -9.1393
}
```

- `rideId` (UUID, optional): the ride the emergency belongs to; must be yours.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "SOS alert triggered successfully",
  "data": {
    "alert": {
      "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
      "rideId": null,
      "initiatorId": "<user id>",
      "initiatorRole": "CUSTOMER",
      "lat": 38.7223,
      "lng": -9.1393,
      "status": "ACTIVE",
      "resolvedById": null,
      "notes": null,
      "createdAt": "2026-01-01T10:00:00.000Z",
      "updatedAt": "2026-01-01T10:00:00.000Z",
      "initiator": {
        "id": "<user id>",
        "firstName": "Ana",
        "lastName": "Silva",
        "phone": "+351912345678"
      }
    },
    "smsSentTo": 2,
    "rideStatusUpdated": false
  }
}
```

- `smsSentTo` is a **number**: how many emergency contacts were texted successfully.
- `rideStatusUpdated` is a **boolean**: `true` only when a `rideId` was sent and the ride was moved to `EMERGENCY` (see *Ride status transitions*).
- `alert` is the alert record: `id`, `rideId` (`null` without a ride), `initiatorId`, `initiatorRole` (`CUSTOMER` or `DRIVER`), `lat`, `lng`, `status`, `resolvedById`, `notes`, `createdAt`, `updatedAt`, plus an `initiator` object (`id`, `firstName`, `lastName`, `phone`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The `rideId` is not your ride. |
| 404 | `NOT_FOUND` | No such ride / user. |
| 422 | `VALIDATION_ERROR` | Coordinates out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Review a completed ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/reviews` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER`, `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › Review a completed ride |

A Customer reviews the Driver, or a Driver the Customer, of a **COMPLETED** ride (`rideId`). One review per participant per ride.

**Request body**

```json
{
  "rideId": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
  "rating": 5,
  "comment": "Smooth and friendly ride."
}
```

- `rating`: integer 1-5. `comment` optional, max 500.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Review submitted successfully",
  "data": {
    "review": {
      "id": "<uuid>",
      "rideId": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "authorId": "<user id>",
      "targetId": "<user id>",
      "rating": 5,
      "comment": "Smooth and friendly ride.",
      "createdAt": "2026-01-01T10:00:00.000Z",
      "updatedAt": "2026-01-01T10:00:00.000Z",
      "author": { "id": "<user id>", "firstName": "Ana", "lastName": "Silva" },
      "target": { "id": "<user id>", "firstName": "Rui", "lastName": "Costa" }
    }
  }
}
```

`author` is the reviewer and `target` the person reviewed.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 400 | `BAD_REQUEST` | Ride not COMPLETED; no driver assigned; already reviewed. |
| 403 | `FORBIDDEN` | Not a participant, or a role other than Customer / Driver. |
| 422 | `VALIDATION_ERROR` | Rating outside 1-5. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Reviews about me

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/reviews/me` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › Reviews about me |

Reviews other users wrote about the signed-in account, newest first. Not paginated. Each review has the review fields plus `author` (`id`, `firstName`, `lastName`, `role`) and a `ride` summary (`id`, `pickupAddress`, `dropoffAddress`, `completedAt`). `total` is the number of reviews returned.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reviews retrieved successfully",
  "data": {
    "reviews": [],
    "total": 0
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Add an emergency contact

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/emergency-contacts` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › Add an emergency contact |

Adds a person who is texted when you raise an SOS or share a ride. At most **3** contacts per account.

**Request body**

```json
{
  "name": "Maria Silva",
  "phoneNumber": "+351912345678",
  "relation": "Sister"
}
```

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Emergency contact added successfully",
  "data": {
    "contact": {
      "id": "<uuid>",
      "name": "Maria Silva",
      "phoneNumber": "+351912345678",
      "relation": "Sister"
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | You can only add up to 3 emergency contacts. |
| 422 | `VALIDATION_ERROR` | Field length out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List my emergency contacts

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/support/emergency-contacts` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › List my emergency contacts |

Your emergency contacts (oldest first). There is no delete endpoint yet.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Emergency contacts retrieved successfully",
  "data": {
    "contacts": [
      {
        "id": "<uuid>",
        "name": "Maria Silva",
        "phoneNumber": "+351912345678",
        "relation": "Sister"
      }
    ],
    "total": 1
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Create a support ticket

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/tickets` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › Create a support ticket |

Opens a ticket. A `SAFETY` ticket is always `CRITICAL`. Saves `ticketId`.

**Request body**

```json
{
  "subject": "Lost item in the car",
  "description": "I left my umbrella on the back seat of the Sedan.",
  "type": "LOST_ITEM",
  "priority": "MEDIUM"
}
```

- `type`: SAFETY | COMPLAINT | LOST_ITEM | GENERAL. `priority` optional: LOW | MEDIUM | HIGH | CRITICAL.
- `subject` 3-150 chars, `description` 10-2000. `rideId` (UUID) optional.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Support ticket created successfully",
  "data": {
    "ticket": {
      "id": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
      "subject": "Lost item in the car",
      "type": "LOST_ITEM",
      "priority": "MEDIUM",
      "status": "OPEN",
      "rideId": null
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Subject / description too short or long, bad `type`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List support tickets

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/support/tickets` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `status` (OPEN \| IN_PROGRESS \| RESOLVED, optional) - Filter by status.<br>`priority` (LOW \| MEDIUM \| HIGH \| CRITICAL, optional) - Filter by priority.<br>`page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100. |
| **Postman** | 08 - Shared Resources › Reviews and support › List support tickets |

Your tickets with their messages. An Admin / Super Admin sees **every** ticket (with the requesting user instead of the messages).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support tickets retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "tickets": [
      {
        "id": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
        "status": "OPEN",
        "messages": []
      }
    ],
    "total": 1
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid filter or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Add a message to a ticket

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/tickets/:id/messages` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Reviews and support › Add a message to a ticket |

Adds a message to your ticket (`ticketId`). A resolved ticket accepts no more messages from its owner; Admins may always reply. A message on an `OPEN` ticket moves it to `IN_PROGRESS`, whoever writes it. When an Admin replies to a ticket that has no admin yet, that Admin becomes the ticket's admin (`adminId`).

**Request body**

```json
{
  "message": "Any update on this?"
}
```

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ticket message sent successfully",
  "data": {
    "message": {
      "id": "<uuid>",
      "ticketId": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
      "senderId": "<uuid>",
      "message": "Any update on this?"
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ticket. |
| 403 | `FORBIDDEN` | Not your ticket. |
| 400 | `BAD_REQUEST` | The ticket is resolved. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List my notifications

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/notifications` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100.<br>`unread` ("true" \| "false", optional) - `true` returns only unread notifications. |
| **Postman** | 08 - Shared Resources › Notifications › List my notifications |

Your inbox. **Pagination is in `data.pagination`** (with `totalPages`), not in `meta`, and `data.unreadCount` is the badge number. Saves the first notification id as `notificationId`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notifications retrieved successfully",
  "data": {
    "notifications": [
      {
        "id": "f0a1b2c3-d4e5-4f60-9182-93a4b5c6d7e8",
        "isRead": false
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "totalPages": 1
    },
    "unreadCount": 1
  }
}
```

> **Note:** Notification columns other than `id` / `isRead` require verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid paging value or `unread`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Mark all notifications as read

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/notifications/read-all` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Notifications › Mark all notifications as read |

Marks every notification of the account as read. No body.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "All notifications marked as read",
  "data": {
    "updatedCount": 3
  }
}
```

`updatedCount` is the number of notifications that were unread and are now read (`0` when there was nothing to mark).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Mark one notification as read

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/notifications/:id/read` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › Notifications › Mark one notification as read |

Marks one of your notifications (`notificationId`) as read. No body.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification marked as read",
  "data": {
    "notification": {
      "id": "f0a1b2c3-d4e5-4f60-9182-93a4b5c6d7e8",
      "isRead": true
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such notification (or not yours). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Upload a single file

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/upload` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: multipart/form-data` (set automatically by the browser / HTTP client) |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › File upload › Upload a single file |

Uploads one file as **multipart/form-data** (field `file`) and returns its storage URL. Pick `uploadFolder` first: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general`. Other endpoints only accept URLs from the folder they expect. JPEG, PNG, WEBP or PDF, max **10 MB**. In Postman, choose a file for the `file` row (do not set `Content-Type` yourself). Saves `uploadedFileUrl`.

**Request body**

`multipart/form-data` fields:

| Field | Type | Description |
|---|---|---|
| `file` | file | The file. JPEG, PNG, WEBP or PDF, max 10 MB. |
| `folder` | text | Target folder: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general` (default). |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File uploaded successfully",
  "data": {
    "key": "kyc-documents/1733000000000-license.jpg",
    "url": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
    "originalName": "license.jpg",
    "mimetype": "image/jpeg",
    "size": 245123
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `NO_FILE` | No file in the `file` field. |
| 400 | `INVALID_FILE_TYPE` | Not JPEG / PNG / WEBP / PDF. |
| 413 | `FILE_TOO_LARGE` | Over 10 MB. |
| 422 | `VALIDATION_ERROR` | Unknown `folder`. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 30 uploads per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Upload several files

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/upload/multiple` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: multipart/form-data` (set automatically by the browser / HTTP client) |
| **Query parameters** | None |
| **Postman** | 08 - Shared Resources › File upload › Upload several files |

Uploads up to **10** files (multipart field `files`, repeat the row) to one folder. If any file fails, none are kept.

**Request body**

`multipart/form-data` fields:

| Field | Type | Description |
|---|---|---|
| `files` | file | Up to 10 files (repeat the field). JPEG, PNG, WEBP or PDF, max 10 MB each. |
| `folder` | text | Target folder: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general` (default). |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "2 file(s) uploaded successfully",
  "data": [
    {
      "key": "...",
      "url": "...",
      "originalName": "a.jpg",
      "mimetype": "image/jpeg",
      "size": 1000
    }
  ]
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `NO_FILES` | No file in the `files` field. |
| 400 | `INVALID_FILE_TYPE` | Not JPEG / PNG / WEBP / PDF. |
| 413 | `FILE_TOO_LARGE` | A file is over 10 MB. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.
