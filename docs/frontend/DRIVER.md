# Driver Panel

Postman folder: **03 - Driver Panel** (sign-up and sign-in: *01 - Shared Authentication*, `portal=driver`).

## A. Overview

- **Purpose:** drivers register, pass KYC, register a vehicle, go online and serve rides.
- **Role:** `DRIVER`.
- **Capabilities:** sign-up/sign-in; KYC documents; vehicle registration and photos; eligibility check; availability and location; accept rides and move them through their statuses; trip history; reviews, support, notifications.
- **Authentication:** Bearer access token + `X-Auth-Portal: driver` on password routes.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | `POST /auth/driver/signup` (`{ email, password }`) -> `POST /auth/verify-otp` (`201`) |
| Resend code | `POST /auth/driver/resend-otp` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: driver` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: driver` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_driver` (1 day, or 30 days with `rememberMe`). Native driver apps should send `X-Client-Platform: mobile` to receive the refresh token in the JSON.
- A new driver is `PENDING_VERIFICATION`: they **can** sign in and use the onboarding APIs, but cannot go online until approved and eligible.

## C. API reference

### My driver dashboard

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Dashboard and eligibility › My driver dashboard |

The Driver's profile with account, KYC document set and the current (ACTIVE) vehicle.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver dashboard retrieved successfully",
  "data": {
    "profile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "isAvailable": false,
      "kycStatus": "NOT_SUBMITTED",
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com",
        "phone": null,
        "status": "PENDING_VERIFICATION",
        "fcmToken": null
      },
      "document": null,
      "vehicle": null
    }
  }
}
```

> **Note:** Only the `user` block, `document`, `vehicle` and `isAvailable`/`kycStatus` are confirmed; other `DriverProfile` columns require verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Am I eligible to receive rides?

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me/eligibility` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Dashboard and eligibility › Am I eligible to receive rides? |

Evaluates dispatch eligibility from the database: KYC documents, Operator association, vehicle and assignment. `reasons` lists every blocker with a stable `code` the app can show; an empty list with `eligible: true` means the driver may go online.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver is not eligible for dispatch",
  "data": {
    "eligible": false,
    "qualified": false,
    "isAvailable": false,
    "reasons": [
      {
        "code": "DRIVER_DOCUMENTS_MISSING",
        "message": "Driver KYC documents are missing"
      }
    ]
  }
}
```

> **Note:** `message` is "Driver is eligible for dispatch" when `eligible` is true.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### My trip history

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me/history` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 10, max 100. |
| **Postman** | 03 - Driver Panel › Dashboard and eligibility › My trip history |

Completed and cancelled rides of the Driver, newest first. Pagination is in `data.pagination` (not in `meta`).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Trip history retrieved successfully",
  "data": {
    "items": [
      {
        "id": "<uuid>",
        "status": "COMPLETED",
        "pickupAddress": "...",
        "dropoffAddress": "...",
        "distanceKm": 6.1,
        "durationMinutes": 14,
        "estimatedFare": 8.75,
        "finalFare": 8.9,
        "vehicleType": "Sedan",
        "vehicleClass": "ECONOMY",
        "cancellationReason": null,
        "requestedAt": "...",
        "completedAt": "...",
        "cancelledAt": null,
        "customer": {
          "firstName": "Ana",
          "lastName": "Silva",
          "averageRating": 4.9
        }
      }
    ],
    "pagination": {
      "total": 1,
      "page": 1,
      "limit": 10,
      "totalPages": 1,
      "hasNextPage": false,
      "hasPrevPage": false
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | `page` / `limit` not positive integers, or `limit` > 100. |
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update my profile / go online or offline (Driver)

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/profile/me` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Profile and availability › Update my profile / go online or offline (Driver) |

Updates the Driver profile. `isAvailable: true` (go online) is refused unless the driver is eligible (see *Am I eligible*); going offline is always allowed. The phone number is not editable (`422`).

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "isAvailable": true,
  "currentLatitude": 38.7223,
  "currentLongitude": -9.1393
}
```

- Optional: `firstName`, `lastName`.
- Customer-only fields (`homeAddress`, `avatar`, ...) are silently ignored for a Driver (unknown keys are stripped, not rejected).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile updated successfully",
  "data": {
    "id": "<uuid>",
    "email": "driver@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "João",
    "lastName": "Costa",
    "role": "DRIVER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "en",
    "profile": {
      "licenseNumber": null,
      "totalRides": 0,
      "averageRating": 0,
      "isAvailable": true,
      "currentLatitude": 38.7223,
      "currentLongitude": -9.1393
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `DRIVER_NOT_ELIGIBLE` | Going online while not eligible: `errorSources[].path` lists the eligibility reason codes. |
| 422 | `VALIDATION_ERROR` | `phone` sent (never editable) or a wrongly typed field. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### KYC - list required documents

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/requirements` |
| **Authentication** | Public (no access token) |
| **Permission** | None (public) |
| **Headers** | None |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › KYC onboarding › KYC - list required documents |

Public. The five documents a Driver must submit, with their labels and whether an expiry date is required.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "KYC requirements retrieved successfully",
  "data": [
    {
      "documentType": "DRIVING_LICENSE",
      "label": "Valid Driver License",
      "description": "A government-issued driver's license that is currently valid.",
      "requiresExpiry": true
    },
    {
      "documentType": "NATIONAL_ID",
      "label": "National Identification Document",
      "description": "...",
      "requiresExpiry": false
    }
  ]
}
```

> **Note:** Five entries: `DRIVING_LICENSE`, `NATIONAL_ID`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS`, `TAX_ID`.

### KYC - my status

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/status` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › KYC onboarding › KYC - my status |

The Driver's KYC status and review result.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "KYC status retrieved successfully",
  "data": {
    "isComplete": false,
    "isFullyApproved": false,
    "document": null
  }
}
```

> **Note:** `document` is the submitted document set (same shape as *KYC - my submitted documents*) once documents were submitted.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### KYC - submit all documents

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/kyc/documents` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › KYC onboarding › KYC - submit all documents |

Submits **all five** documents at once (no partial submissions). Each `documentUrl` must be a URL returned by the upload API with `folder=kyc-documents`. For a quick test, upload one file (*Shared Resources > Upload a single file*, `uploadFolder=kyc-documents`) and the same `uploadedFileUrl` is used for every document. The driving licence needs an `expiryDate`.

**Request body**

```json
{
  "documents": [
    {
      "documentType": "DRIVING_LICENSE",
      "expiryDate": "2030-12-31T00:00:00Z"
    }
  ]
}
```

- Each `documentType` may appear once; all five types are required.
- `expiryDate`: ISO 8601 datetime.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "KYC documents submitted successfully",
  "data": {
    "message": "All 7 KYC documents submitted successfully. Your application is now under review.",
    "document": "<saved document set>"
  }
}
```

> **Note:** Known backend wart: the inner `data.message` says "7 documents" although five are required. Do not display it; use the outer `message`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | A document is missing/duplicated, or a URL is not from the `kyc-documents` upload folder. |
| 409 | `CONFLICT` | The account standing does not allow a (re)submission. |
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### KYC - my submitted documents

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/me` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › KYC onboarding › KYC - my submitted documents |

The Driver's submitted document set with its verification status, or `null` if nothing was submitted.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents retrieved successfully",
  "data": {
    "id": "<uuid>",
    "drivingLicenseUrl": "...",
    "nationalIdUrl": "...",
    "driverSelfieUrl": "...",
    "proofOfAddressUrl": "...",
    "taxIdUrl": "...",
    "verificationStatus": "PENDING",
    "reviewNote": null,
    "rejectionReason": null,
    "reviewedAt": null
  }
}
```

> **Note:** Field list taken from the driver document select; expiry fields require verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Register my vehicle

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/vehicles` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Vehicle › Register my vehicle |

Registers the Driver's vehicle and makes it the ACTIVE assignment. Without an Operator association the vehicle stays unaffiliated; with one it is created under the Operator (which must be APPROVED). The licence plate is generated (must be unique). Saves `vehicleId`.

**Request body**

```json
{
  "vehicleClass": "ECONOMY",
  "vehicleType": "Sedan",
  "brand": "Toyota",
  "model": "Corolla",
  "year": 2022,
  "color": "White",
  "licensePlate": "AA-12-BB"
}
```

- `vehicleClass`: ECONOMY | COMFORT | PREMIUM. `vehicleType`: SUV | Sedan | Hatchback | Micro | Motorcycle | PickupTruck.
- `year`: 1990 to next year. Optional: `capacity`, `registrationDocumentUrl`, `insuranceDocumentUrl` (upload folder `vehicle-documents`) and their `...ExpiryDate` (ISO 8601).

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Vehicle created successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Licence plate already registered to another vehicle. |
| 409 | `CONFLICT` | This vehicle or driver already has an active assignment. |
| 403 | `FORBIDDEN` | The associated Operator is not approved for vehicles. |
| 422 | `VALIDATION_ERROR` | Invalid enum value, year or URL. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### My vehicle

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/vehicles/me` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Vehicle › My vehicle |

The Driver's current (ACTIVE) vehicle with its approval status.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle retrieved successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle registered yet. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update my vehicle

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/vehicles` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Vehicle › Update my vehicle |

Updates the Driver's own vehicle (any subset of the registration fields). A vehicle managed by an Operator cannot be edited by the Driver.

**Request body**

```json
{
  "color": "Black",
  "capacity": 4
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle updated successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "Black",
    "licensePlate": "AA-12-BB",
    "capacity": 4,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle. |
| 403 | `FORBIDDEN` | The vehicle is managed by an Operator. |
| 400 | `BAD_REQUEST` | Licence plate already registered to another vehicle. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Save vehicle photos

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/vehicles/photos` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Vehicle › Save vehicle photos |

Attaches 1-5 photo URLs to the vehicle. Each URL must come from the upload API with `folder=vehicle-photos` (set `uploadFolder=vehicle-photos` and upload first).

**Request body**

```json
{
  "photos": [
    "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg"
  ]
}
```

- `photos`: 1 to 5 unique URLs.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle photos saved successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [
      "https://storage.example.com/deligo/vehicle-photos/1733000000000-front.jpg"
    ],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle. |
| 400 | `BAD_REQUEST` | More than 5 photos in total. |
| 422 | `VALIDATION_ERROR` | A URL is not from the `vehicle-photos` folder, or duplicates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update my live location

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/location` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Rides › Update my live location |

Publishes the Driver's position (used for dispatch discovery). Call periodically while online.

**Request body**

```json
{
  "lat": 38.7223,
  "lng": -9.1393
}
```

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

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Latitude / longitude out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Accept a ride

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/accept` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Rides › Accept a ride |

Accepts a REQUESTED ride (`rideId`, created by a Customer). The Driver must be online and eligible. No body.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride accepted successfully",
  "data": {
    "ride": {
      "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "status": "ACCEPTED",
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
| 400 | `BAD_REQUEST` | You are not available, or the ride is no longer available. |
| 409 | `CONFLICT` | You already have an active ride. |
| 403 | `DRIVER_NOT_ELIGIBLE` | The Driver is not eligible (reason codes in `errorSources[].path`). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update ride status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/status` |
| **Authentication** | Bearer access token |
| **Permission** | `DRIVER` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 03 - Driver Panel › Rides › Update ride status |

Moves the assigned ride forward: ACCEPTED -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`. Run it once per step: the `rideStatus` variable moves on by itself after each success. Completion may carry the measured distance, duration, tolls and waiting time.

**Request body**

```json
{
  "status": "DRIVER_ARRIVED"
}
```

- `status`: DRIVER_ARRIVED | IN_PROGRESS | COMPLETED. In Postman the `rideStatus` variable holds the next step and advances after each successful run (DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED).
- For `COMPLETED` optionally: `finalDistanceKm`, `finalDurationMinutes`, `actualDistanceKm`, `actualDurationMinutes`, `tolls`, `waitingTimeMinutes`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride status updated successfully",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** The result object of `RideService.updateRideStatus` requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 403 | `FORBIDDEN` | You are not the assigned driver for this ride. |
| 400 | `BAD_REQUEST` | Invalid status transition (`Invalid ride status transition: A → B.`). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that a Driver can call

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
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | `POST` | `/api/v1/auth/verify-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#verify-code---customer-sign-insign-up-and-driveroperator-sign-up) |
| Driver - Sign up (step 1: send code) | `POST` | `/api/v1/auth/driver/signup` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#driver---sign-up-step-1-send-code) |
| Driver - Resend sign-up code | `POST` | `/api/v1/auth/driver/resend-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#driver---resend-sign-up-code) |
| Login - Driver / Operator / Fleet Manager / Admin | `POST` | `/api/v1/auth/login` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#login---driver--operator--fleet-manager--admin) |
| Forgot password - request reset code | `POST` | `/api/v1/auth/forgot-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#forgot-password---request-reset-code) |
| Reset password - set a new password with the code | `POST` | `/api/v1/auth/reset-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#reset-password---set-a-new-password-with-the-code) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflows

**Onboarding wizard**
1. Sign up and verify the code.
2. `GET /kyc/requirements` -> the five documents (`DRIVING_LICENSE` needs an expiry date).
3. For each document: `POST /upload` with `folder=kyc-documents` -> keep `data.url`.
4. `POST /kyc/documents` with **all five** documents. Poll `GET /kyc/status` / `GET /kyc/documents/me` until an Admin decides.
5. After approval: `POST /vehicles` and `POST /vehicles/photos` (photos from folder `vehicle-photos`).
6. `GET /drivers/me/eligibility` -> if `eligible` is false, show each `reasons[].message` (switch on `reasons[].code`).

**Going online.** `PATCH /profile/me` with `{ "isAvailable": true }`. A `403 DRIVER_NOT_ELIGIBLE` carries the reasons in `errorSources[].path`. While online, send `PATCH /rides/location` periodically.

**Serving a ride.** `PATCH /rides/:id/accept` -> `PATCH /rides/:id/status` with `DRIVER_ARRIVED`, then `IN_PROGRESS`, then `COMPLETED` (optionally with measured distance/duration, tolls, waiting time). Cancel with `POST /rides/:id/cancel`.

**History and dashboard.** `GET /drivers/me` (profile, KYC set, current vehicle), `GET /drivers/me/history?page=&limit=` (`data.items` + `data.pagination`).

### Eligibility reason codes

`GET /drivers/me/eligibility` and `DRIVER_NOT_ELIGIBLE` errors use stable codes. Switch on the code, show the message.

| Area | Codes |
|---|---|
| Account | `USER_NOT_FOUND`, `USER_NOT_DRIVER`, `USER_NOT_ACTIVE`, `USER_SUSPENDED`, `DRIVER_PROFILE_MISSING`, `DRIVER_PROFILE_DELETED`, `DRIVER_SUSPENDED`, `DRIVER_BLOCKED`, `KYC_NOT_APPROVED` |
| Documents | `DRIVER_DOCUMENTS_MISSING`, `DRIVER_DOCUMENTS_PENDING`, `DRIVER_DOCUMENTS_REJECTED`, `DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING` |
| Operator | `OPERATOR_ASSOCIATION_MISSING`, `OPERATOR_ASSOCIATION_PENDING`, `OPERATOR_ASSOCIATION_SUSPENDED`, `OPERATOR_ASSOCIATION_TERMINATED`, `OPERATOR_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `OPERATOR_LICENCE_EXPIRED`, `OPERATOR_LICENCE_EXPIRY_MISSING` |
| Vehicle | `VEHICLE_ASSIGNMENT_MISSING`, `VEHICLE_ASSIGNMENT_NOT_ACTIVE`, `ASSIGNMENT_CONFLICT`, `VEHICLE_NOT_APPROVED`, `VEHICLE_SUSPENDED`, `VEHICLE_OPERATOR_MISMATCH`, `VEHICLE_DOCUMENT_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`, `VEHICLE_DOCUMENT_EXPIRY_MISSING` |
| Per request | `VEHICLE_TYPE_MISMATCH` (the driver's vehicle type does not fit the ride), `DRIVER_HAS_ACTIVE_RIDE` |

Which codes can actually occur depends on the deployment's dispatch policy (in explicit development the Operator checks can be off).

## E. Permission restrictions

- Driver-only APIs refuse every other role (`403`).
- **Driver-Operator association:** a Driver may be associated with an Operator; when the association is ACTIVE, a newly registered vehicle is created under that Operator (which must be `APPROVED`). **No API creates or ends an association yet** - it is read by the eligibility check only.
- **Driver-vehicle assignment:** registering a vehicle creates the Driver's ACTIVE assignment. A vehicle managed by an Operator **cannot be edited by the Driver** (`403`). One ACTIVE vehicle per driver.
- **Eligibility-controlled operations:** going online, being listed in nearby-driver searches and accepting a ride all re-check eligibility from the database. Going **offline** is always allowed.
- A Driver sees only the rides they drive; `PATCH /rides/:id/status` works only on the assigned ride (`403` otherwise).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: driver` on login / forgot / reset.
- **Files:** upload first, then send URLs. KYC documents must come from `kyc-documents`, vehicle photos from `vehicle-photos` (max 5), vehicle documents from `vehicle-documents`.
- **Validation:** `vehicleClass` `ECONOMY|COMFORT|PREMIUM`; `vehicleType` `SUV|Sedan|Hatchback|Micro|Motorcycle|PickupTruck` (case-sensitive); `year` 1990..next year; ISO 8601 for expiry dates; licence plate must be unique.
- **Do not display** `data.message` of `POST /kyc/documents`: it says "7 documents" although five are required (use the outer `message`).
- **Common mistakes:** sending fewer than five KYC documents; using a URL from the wrong upload folder; trying to go online before eligibility; forgetting `X-Auth-Portal`; treating `PENDING_VERIFICATION` as blocked (it is the normal onboarding state).
