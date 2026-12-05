# Customer Panel

Postman folder: **02 - Customer Panel** (sign-in: *01 - Shared Authentication > Customer sign-in*).

## A. Overview

- **Purpose:** passengers book rides, follow them, rate drivers and contact support.
- **Role:** `CUSTOMER`.
- **Capabilities:** sign in/up with a code or social account; edit profile and add a missing contact; search nearby drivers; estimate fares; request immediate or scheduled rides; recurring rides; validate promo codes; cancel/share rides; SOS; reviews; support tickets and emergency contacts; notifications.
- **Authentication:** Bearer access token (see [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md)).

## B. Authentication flow

| Step | API | Notes |
|---|---|---|
| Request code | `POST /auth/customer/request-otp` | Send **one** of `email` / `contactNumber` (Portuguese mobile). Returns `authSessionId`, `maskedTarget`, `expiresIn` (300 s). |
| Resend | `POST /auth/customer/resend-otp` | 60 s cooldown; 3 resends per session. |
| Verify | `POST /auth/verify-otp` | `200` existing account, `201` new account (`data.isNewUser`). 5 tries per code, then `429` and a new code is needed. |
| Social | `POST /auth/google`, `/auth/facebook`, `/auth/apple` | Provider token in the body. Sets the 30-day cookie unless `rememberMe: false`. |
| Refresh | `POST /auth/refresh` | Cookie `rt_customer`, empty body. |
| Logout | `POST /auth/logout`, `/auth/logout-all` | |
| Sessions | `GET /auth/sessions`, `DELETE /auth/sessions/:sessionId` | |

- **No password, no password recovery, no `/auth/login`.** `X-Auth-Portal: customer` on a password route is refused (`AUTH_PORTAL_NO_PASSWORD`).
- Portal header: not needed (send `customer` only on refresh/logout when the same browser also holds other portals).
- Cookie: `rt_customer`.

## C. API reference

### Update my profile (Customer)

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/profile/me` |
| **Authentication** | Bearer access token |
| **Permission** | Any signed-in account; this section is the Customer's. A Driver uses the same route with its own body ([DRIVER.md](DRIVER.md)). Any other role gets `400 PROFILE_UPDATE_FAILED`, not `403`. |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Profile › Update my profile (Customer) |

Updates the Customer profile. Send only the fields you want to change. The **phone number cannot be changed here** (sending `phone` is a `422`); add a missing contact with the contact-verification requests below. `avatar` must be a URL returned by the upload API (`folder=avatars`).

Run *Login / Verify code* as a Customer first.

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "firstName": "Ana",
  "lastName": "Silva",
  "preferredLanguage": "pt",
  "homeAddress": "Rua Augusta 100, Lisboa",
  "workAddress": "Av. da Liberdade 200, Lisboa",
  "emergencyContactNumber": "+351912345678"
}
```

- `preferredLanguage`: `en` or `pt` (any case).
- `countryCode`: ISO 3166-1 alpha-2, e.g. `PT`.
- `avatar`: upload URL from folder `avatars`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile updated successfully",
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
    "preferredLanguage": "pt",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": "Rua Augusta 100, Lisboa",
      "workAddress": "Av. da Liberdade 200, Lisboa",
      "emergencyContactNumber": "+351912345678"
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Unknown/forbidden field (`phone`), invalid `preferredLanguage` / `countryCode` / `avatar` URL. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 400 | `PROFILE_UPDATE_FAILED` | The signed-in role is neither Customer nor Driver (this route has no role guard, so it is not `403`). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Add a contact (step 1: request code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/profile/me/contact/request-otp` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Profile › Add a contact (step 1: request code) |

Customers sign in with e-mail **or** phone. This adds the missing one after proving ownership. `type` is `EMAIL` (send `email`) or `PHONE` (send `phone`, a Portuguese number); sending the other field is a `422`. The code is delivered by e-mail/SMS.

**Next:** set `otp`, then run *step 2*.

**Request body**

```json
{
  "type": "PHONE",
  "phone": "+351912345678"
}
```

- `type: "EMAIL"` with `email` is the other variant.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "PHONE",
    "maskedTarget": "+351*****678",
    "expiresIn": 300
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | The contact is already used by another account, or this account already has a verified one of that type. |
| 422 | `VALIDATION_ERROR` | Wrong combination of `type` and field. |
| 429 | `RATE_LIMIT_EXCEEDED` | Contact rate limiter (10 per 15 minutes) or the code cooldown. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Add a contact (step 2: verify code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/profile/me/contact/verify-otp` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Profile › Add a contact (step 2: verify code) |

Confirms the code from *step 1*. The response is the updated profile.

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
  "otp": "123456"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Contact verified successfully",
  "data": {
    "id": "<uuid>",
    "email": "user@example.com",
    "phone": "+351912345678",
    "isEmailVerified": true,
    "isPhoneVerified": true,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "pt",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": "Rua Augusta 100, Lisboa",
      "workAddress": "Av. da Liberdade 200, Lisboa",
      "emergencyContactNumber": "+351912345678"
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Verification session not found or expired. |
| 400 | `BAD_REQUEST` | Wrong or expired code. |
| 409 | `CONFLICT` | The contact was taken by another account meanwhile. |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many wrong codes / contact rate limiter. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Find nearby drivers

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/search` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Booking a ride › Find nearby drivers |

Returns eligible, online drivers within **5 km** of the pickup point (the database decides eligibility). It does not filter by vehicle type. An empty array is a valid answer.

**Request body**

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393
}
```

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

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Estimate fare

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/estimate` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Booking a ride › Estimate fare |

Returns one fare breakdown per vehicle type (or only the requested `vehicleType`). Rate limited to 10 requests per minute.

**The estimate is cached per customer for 5 minutes.** *Request a ride* checks the request against this cached estimate:

- The cache holds one slot per customer. Each new estimate replaces the whole cache. An estimate for one `vehicleType` therefore makes every other vehicle type unavailable for *Request a ride* until you estimate again.
- `estimatedFare` in the request must match the cached `grandTotal` of the same `vehicleType` within 0.01.
- Re-estimate for the vehicle type the customer chose, then request the ride within 5 minutes. After 5 minutes, or with a different vehicle type, the request fails with `400 ESTIMATED_FARE_MISMATCH`.

`vehicleClass` is derived from the vehicle type:

| Vehicle type | `vehicleClass` |
|---|---|
| `Hatchback` | `ECONOMY` |
| `Micro` | `ECONOMY` |
| `Motorcycle` | `ECONOMY` |
| `Sedan` | `COMFORT` |
| `PickupTruck` | `COMFORT` |
| `SUV` | `PREMIUM` |

**Request body**

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffLat": 38.7742,
  "dropoffLng": -9.1342,
  "vehicleType": "Sedan"
}
```

- `promoCode` (string, optional) applies a promo to the estimate. A code that is invalid, inactive, expired, exhausted, already used by this customer, or whose minimum ride value the fare does not reach is **silently ignored**: there is no error, no discount, and `promoCode` in the response is `null`. Check the code with [Validate a promo code](#validate-a-promo-code) first. If you then send the same code to *Request a ride*, the request is refused (`400 BAD_REQUEST` when the code itself is unusable, `400 ESTIMATED_FARE_MISMATCH` when the code is valid but the estimate did not apply it).
- `stops` (array, max 5) of `{ address, lat, lng }`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fare estimates retrieved successfully",
  "data": [
    {
      "vehicleType": "Sedan",
      "vehicleClass": "COMFORT",
      "distanceKm": 6.1,
      "estimatedDurationMinutes": 14,
      "surgeMultiplier": 1,
      "baseFare": 2.5,
      "distanceFare": 4.2,
      "timeFare": 1.4,
      "subtotal": 8.1,
      "surgeAmount": 0,
      "serviceFee": 0.3,
      "taxAmount": 0.35,
      "zoneSurcharges": [],
      "zoneSurchargeTotal": 0,
      "promoCode": null,
      "discountAmount": 0,
      "grandTotal": 8.75
    }
  ]
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 429 | `RATE_LIMIT_EXCEEDED` | More than 10 ride requests/estimates per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Request a ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/request` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Booking a ride › Request a ride |

Books a ride and dispatches nearby eligible drivers. `estimatedFare` must match the estimate for the same trip (run *Estimate fare* first, for the chosen `vehicleType`, and request within 5 minutes; see *Estimate fare*). Saves `rideId`. Only one active ride per customer is allowed. Add `scheduledAt` (ISO date **more than 31 minutes** ahead) to schedule instead of dispatching now.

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
  "estimatedFare": 8.75
}
```

- `promoCode` (optional) must be the same one used in the estimate.
- `stops` (optional, max 5 `{address, lat, lng}`).
- `scheduledAt` (optional ISO 8601, **more than 31 minutes** in the future; an earlier time is a `422`, and the error message still says "30 minutes").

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
      "estimatedFare": 8.75
    },
    "scheduled": false,
    "dispatchedDriverIds": [
      "<driver user ids>"
    ]
  }
}
```

- `dispatchedDriverIds` lists the user ids of the drivers who were notified. **An empty array is not an error:** when no eligible driver is within 5 km the ride is still created with status `REQUESTED` and `dispatchedDriverIds: []`. Keep polling `GET /rides/:id` (or listen for ride updates) until a driver accepts or the customer cancels.
- A scheduled ride answers `message: "Ride scheduled successfully"` with `scheduled: true`, an extra `message` field, and `dispatchedDriverIds: []` (drivers are searched later, 30 minutes before pickup). The `ride` object has the fields listed under [Get one ride](SHARED-RESOURCES.md#get-one-ride) plus the rest of the ride record.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | You already have an active ride. |
| 400 | `ESTIMATED_FARE_MISMATCH` | The estimated fare does not match the cached estimate (no estimate for this `vehicleType`, the estimate expired after 5 minutes, or the fare differs by more than 0.01). The same code is returned when the `promoCode` or the zone surcharges for the route differ from the estimate. Request a new estimate and retry. |
| 400 | `BAD_REQUEST` | The `promoCode` itself is not usable: invalid, inactive, expired, exhausted or already used, or the fare is below its minimum ride value. |
| 422 | `VALIDATION_ERROR` | Invalid coordinates / vehicle type / `scheduledAt` too soon. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 10 ride requests per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Create a recurring ride profile

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/recurring` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Recurring rides › Create a recurring ride profile |

Schedules rides that repeat on chosen weekdays. Send `startDate` and `endDate` (ISO 8601 datetimes). `endDate` must be after `startDate` and in the future, otherwise the request fails with 400 `BAD_REQUEST`. The server does not generate dates. Saves `recurringProfileId`.

**Request body**

```json
{
  "vehicleType": "Sedan",
  "pickupAddress": "Praça do Comércio, Lisboa",
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffAddress": "Aeroporto de Lisboa",
  "dropoffLat": 38.7742,
  "dropoffLng": -9.1342,
  "daysOfWeek": [
    1,
    2,
    3,
    4,
    5
  ],
  "timeOfDay": "08:30",
  "startDate": "2026-12-04T00:00:00.000Z",
  "endDate": "2027-01-03T00:00:00.000Z"
}
```

- `daysOfWeek`: integers 1-7 (1 = Monday), at least one.
- `timeOfDay`: `HH:MM`.
- `vehicleType` here is one of Hatchback, Micro, Sedan, SUV, Motorcycle, PickupTruck.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Recurring ride profile created successfully",
  "data": {
    "profile": {
      "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
      "isActive": true
    }
  }
}
```

> **Note:** The profile echoes the submitted fields; full field list requires verification against `RecurringRideProfile`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | `endDate` is not after `startDate`, or not in the future. |
| 422 | `VALIDATION_ERROR` | Invalid weekday / time / coordinates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List my recurring ride profiles

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides/recurring` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Recurring rides › List my recurring ride profiles |

Lists the Customer's recurring profiles. Not paginated.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring ride profiles retrieved successfully",
  "data": {
    "profiles": [
      {
        "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
        "isActive": true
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
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Deactivate a recurring ride profile

| Field | Description |
|---|---|
| **Method** | `DELETE` |
| **Endpoint** | `/api/v1/rides/recurring/:id` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Recurring rides › Deactivate a recurring ride profile |

Deactivates (does not delete) one of your recurring profiles. Uses `recurringProfileId`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring ride profile deactivated successfully",
  "data": {
    "profile": {
      "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
      "isActive": false
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such profile. |
| 403 | `FORBIDDEN` | The profile belongs to another customer. |
| 400 | `BAD_REQUEST` | Already inactive. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Validate a promo code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/promotions/validate` |
| **Authentication** | Bearer access token |
| **Permission** | `CUSTOMER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 02 - Customer Panel › Promotions › Validate a promo code |

Checks a promo code against a fare for this Customer. Create a code first in the Admin panel (*Create promo code*), which saves `promoCode`.

**Request body**

```json
{
  "code": "WELCOME10",
  "estimatedFare": 8.75
}
```

- `code` is trimmed and upper-cased by the server.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promo code validated successfully",
  "data": {
    "discountAmount": 0.88,
    "finalEstimatedFare": 7.87,
    "promoCodeId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid, inactive, expired, exhausted or already-used code; fare below the minimum ride value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that a Customer can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
| List rides | `GET` | `/api/v1/rides` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-rides) |
| Get one ride | `GET` | `/api/v1/rides/:id` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-one-ride) |
| Cancel my ride | `POST` | `/api/v1/rides/:id/cancel` | [SHARED-RESOURCES](SHARED-RESOURCES.md#cancel-my-ride) |
| Share my live ride | `POST` | `/api/v1/rides/:id/share` | [SHARED-RESOURCES](SHARED-RESOURCES.md#share-my-live-ride) |
| Trigger an SOS alert | `POST` | `/api/v1/safety/sos` | [SHARED-RESOURCES](SHARED-RESOURCES.md#trigger-an-sos-alert) |
| Review a completed ride | `POST` | `/api/v1/reviews` | [SHARED-RESOURCES](SHARED-RESOURCES.md#review-a-completed-ride) |
| Reviews about me | `GET` | `/api/v1/reviews/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#reviews-about-me) |
| Add an emergency contact | `POST` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-an-emergency-contact) |
| List my emergency contacts | `GET` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-emergency-contacts) |
| Create a support ticket | `POST` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#create-a-support-ticket) |
| List support tickets | `GET` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-support-tickets) |
| Add a message to a ticket | `POST` | `/api/v1/support/tickets/:id/messages` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-a-message-to-a-ticket) |
| List my notifications | `GET` | `/api/v1/notifications` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-notifications) |
| Mark all notifications as read | `PATCH` | `/api/v1/notifications/read-all` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-all-notifications-as-read) |
| Mark one notification as read | `PATCH` | `/api/v1/notifications/:id/read` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-one-notification-as-read) |
| Upload a single file | `POST` | `/api/v1/upload` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-a-single-file) |
| Upload several files | `POST` | `/api/v1/upload/multiple` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-several-files) |
| Customer - Request sign-in code | `POST` | `/api/v1/auth/customer/request-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#customer---request-sign-in-code) |
| Customer - Resend sign-in code | `POST` | `/api/v1/auth/customer/resend-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#customer---resend-sign-in-code) |
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | `POST` | `/api/v1/auth/verify-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#verify-code---customer-sign-insign-up-and-driveroperator-sign-up) |
| Customer - Sign in with Google | `POST` | `/api/v1/auth/google` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#customer---sign-in-with-google) |
| Customer - Sign in with Facebook | `POST` | `/api/v1/auth/facebook` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#customer---sign-in-with-facebook) |
| Customer - Sign in with Apple | `POST` | `/api/v1/auth/apple` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#customer---sign-in-with-apple) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflows

**Sign in and keep the session.** Request code -> verify -> store `data.tokens.accessToken` in memory -> `GET /profile/me`. On app start use `POST /auth/refresh`.

**Book a ride (immediate).**
1. (optional) `POST /rides/search` to show nearby drivers on the map.
2. `POST /rides/estimate` with pickup/dropoff (and `vehicleType`, `promoCode`) -> an array of fare breakdowns; show `grandTotal` per vehicle type.
3. `POST /rides/request` with the chosen `vehicleType` and the **same** `estimatedFare` (= the estimate's `grandTotal`) and `promoCode`. A changed fare is refused with `ESTIMATED_FARE_MISMATCH`. The estimate is cached for 5 minutes and each new estimate replaces the previous one, so estimate again for the chosen vehicle type and request within 5 minutes. Keep `data.ride.id`.
4. Poll `GET /rides/:id` (or use the Socket.IO channel) for status changes: `REQUESTED` -> `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED` (or `CANCELLED`, `EMERGENCY`).
5. After `COMPLETED`: `POST /reviews`.

**Schedule a ride.** Same as above with `scheduledAt` (ISO date more than 31 minutes ahead). The response has `scheduled: true`; driver search starts 30 minutes before pickup.

**Recurring rides.** `POST /rides/recurring` (weekdays 1-7, `timeOfDay` `HH:MM`, date range) -> `GET /rides/recurring` -> `DELETE /rides/recurring/:id` to stop.

**Promo codes.** `POST /promotions/validate` returns the discount for a fare. To get the discount on the ride, send the same code to `/rides/estimate` and `/rides/request`.

**Add the missing contact.** A customer who signed in by e-mail can add a phone (and vice versa): `POST /profile/me/contact/request-otp` -> `POST /profile/me/contact/verify-otp`. The phone cannot be changed through `PATCH /profile/me`.

**Cancel / safety.** `POST /rides/:id/cancel` (reason required), `POST /rides/:id/share`, `POST /safety/sos` (add up to 3 emergency contacts first with `POST /support/emergency-contacts`).

## E. Permission restrictions

- A Customer sees only **their own** rides: `GET /rides/:id` on someone else's ride answers `404` (like a missing ride), while `POST /rides/:id/cancel`, `POST /rides/:id/share` and `POST /safety/sos` with that `rideId` answer `403`. The assigned Driver may also cancel and share the same ride. See [Ride ownership](SHARED-RESOURCES.md#ride-ownership-which-status-you-get).
- Only Customers can search drivers, estimate, request rides, manage recurring profiles and validate promo codes.
- A Customer cannot reach any Driver, Operator or Admin API (`403`).
- Only one active ride at a time (`409`).
- Rides can be reviewed only when `COMPLETED`, once per participant.

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`. Cookies: include credentials on `/auth/*` calls.
- **Validation hints:** `otp` exactly 6 digits; phone is a Portuguese number (the server normalises it); latitude -90..90, longitude -180..180; `preferredLanguage` `en`/`pt`; ticket `subject` 3-150, `description` 10-2000 characters.
- **Uploads:** an avatar must be uploaded to folder `avatars` first and its URL sent as `avatar`.
- **Rate limits:** ride estimate/request 10 per minute; code requests 5 per hour per contact.
- **Common mistakes:** changing the fare between estimate and request; sending both `email` and `contactNumber`; sending `phone` to `PATCH /profile/me` (`422`); using `/auth/login` for customers; reading the refresh token from JavaScript (it is HttpOnly); forgetting `credentials: 'include'` on refresh.
