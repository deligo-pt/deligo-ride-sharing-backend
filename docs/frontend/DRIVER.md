# Driver Panel

Postman folder: **03 - Driver Panel** (sign-up and sign-in: *01 - Shared Authentication*, `portal=driver`).

## A. Overview

- **Purpose:** drivers register, pass KYC, register a vehicle, go online and serve rides.
- **Role:** `DRIVER`.
- **Capabilities:** sign-up/sign-in; KYC documents; vehicle registration and photos; eligibility check; availability and location; accept rides and move them through their statuses; trip history; reviews, support, notifications.
- **Authentication:** Bearer access token + `X-Auth-Portal: driver` on password routes.
- **Known backend gap - no Driver-Operator association API.** Dispatch eligibility requires an ACTIVE association with an approved Operator, but **no endpoint creates, accepts or ends one** (not for the Driver, not for the Operator, not for an Admin). A Driver who only signs up, passes KYC and registers a vehicle therefore stays ineligible (`OPERATOR_ASSOCIATION_MISSING`) and cannot go online or accept rides until the association is created outside the API (the development seed does this for `driver.ready@deligo.test`). See [Local testing without an Operator](#local-testing-without-an-operator).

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

`profile` has every column of the driver profile, plus three blocks:

- Profile columns: `id`, `userId`, `licenseNumber`, `licenseExpiresAt`, `totalRides`, `totalReviews`, `averageRating`, `kycStatus`, `previousKycStatus`, `isAvailable`, `resumeOnlineAfterRide`, `currentLatitude`, `currentLongitude`, `createdAt`, `updatedAt`, `isDeleted`, `deletedAt`. The example above shows only some of them.
- `user`: `id`, `firstName`, `lastName`, `email`, `phone`, `status`, `fcmToken`.
- `document`: the submitted document set (`id`, the five `...Url` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`), or `null`. Expiry dates are not included.
- `vehicle`: the current vehicle record, or `null`.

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

Submits **all five** documents at once (no partial submissions). Each `documentUrl` must be a URL returned by the upload API with `folder=kyc-documents`. For a quick test, upload one file (*Shared Resources > Upload a single file*, `uploadFolder=kyc-documents`) and the same `uploadedFileUrl` is used for every document. The driving licence should carry an `expiryDate`: submission does not enforce it, but without it the Driver cannot be dispatched (`DRIVER_DOCUMENT_EXPIRY_MISSING`). Only the driving-licence expiry is stored; an `expiryDate` sent on the other four documents is accepted and discarded.

**Request body**

```json
{
  "documents": [
    {
      "documentType": "DRIVING_LICENSE",
      "documentUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
      "expiryDate": "2030-12-31T00:00:00Z"
    },
    {
      "documentType": "NATIONAL_ID",
      "documentUrl": "https://storage.example.com/deligo/kyc-documents/1733000000001-national-id.jpg"
    },
    {
      "documentType": "DRIVER_SELFIE",
      "documentUrl": "https://storage.example.com/deligo/kyc-documents/1733000000002-selfie.jpg"
    },
    {
      "documentType": "PROOF_OF_ADDRESS",
      "documentUrl": "https://storage.example.com/deligo/kyc-documents/1733000000003-proof-of-address.pdf"
    },
    {
      "documentType": "TAX_ID",
      "documentUrl": "https://storage.example.com/deligo/kyc-documents/1733000000004-tax-id.pdf"
    }
  ]
}
```

- All five document types are required (`DRIVING_LICENSE`, `NATIONAL_ID`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS`, `TAX_ID`), each exactly once.
- Every document needs a `documentUrl` returned by `POST /upload` with `folder=kyc-documents`.
- `expiryDate`: ISO 8601 datetime. It is stored only for `DRIVING_LICENSE`; it is accepted but ignored for the other types. A re-submission without a licence expiry clears the one stored before.

> **Warning - submitting again demotes the Driver.** Every successful submission, **even from an already approved Driver**, sets the document set to `PENDING`, the driver profile KYC status to `UNDER_REVIEW` and the account status to `PENDING_VERIFICATION`. The Driver is not eligible (cannot go online or accept rides) until an Admin approves the documents again. Only a `SUSPENDED` or `DEACTIVATED` account is refused (`409 CONFLICT`). Warn the user in the app before they re-submit.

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

The response also has `createdAt` and `updatedAt`. **Expiry dates are not returned** by this endpoint (the licence expiry you submitted is stored but not shown).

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

Registers the Driver's vehicle and makes it the ACTIVE assignment. Without an Operator association the vehicle stays unaffiliated; with one it is created under the Operator (which must be APPROVED). `licensePlate` is a required field of the request body and must be unique: a plate that is already registered to another vehicle is refused with `400 BAD_REQUEST`. Saves `vehicleId`.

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
| 400 | `BAD_REQUEST` | A vehicle is already registered for this driver profile ("Use PATCH to update it."). This is the most common case: a Driver has one vehicle, so call *Update my vehicle* instead. |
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

> **Approval is reset by this call.** Every successful edit sets `approvalStatus` back to `PENDING_REVIEW` and clears `adminNote` and `reviewedAt` (verified in `vehicle.service.ts`), **even if the vehicle was `APPROVED` before**. Until an Admin approves it again (*Vehicle review* in the Admin panel) the Driver fails the eligibility check with `VEHICLE_NOT_APPROVED`: `GET /drivers/me/eligibility` returns `eligible: false` and `PATCH /rides/:id/accept` answers `403 DRIVER_NOT_ELIGIBLE`.
>
> **What the app should do:** after the call show the returned `approvalStatus` ("Your vehicle is being reviewed again"), warn the user **before** they save an edit that it will take the vehicle out of service until it is re-approved, and offer "Go online" only when `GET /drivers/me/eligibility` says `eligible: true`. The Driver is told about the decision by a notification. A vehicle managed by an Operator cannot be edited by the Driver at all (`403`), so this applies to self-registered vehicles.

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

> **Approval is reset by this call.** Saving photos also sets `approvalStatus` back to `PENDING_REVIEW` and clears `adminNote` and `reviewedAt` (verified in `vehicle.service.ts`), **even if the vehicle was `APPROVED` before**. Until an Admin approves it again (*Vehicle review* in the Admin panel) the Driver fails the eligibility check with `VEHICLE_NOT_APPROVED`: `GET /drivers/me/eligibility` returns `eligible: false` and `PATCH /rides/:id/accept` answers `403 DRIVER_NOT_ELIGIBLE`.
>
> **What the app should do:** after the call show the returned `approvalStatus` ("Your vehicle is being reviewed again"), warn the user **before** they save an edit that it will take the vehicle out of service until it is re-approved, and offer "Go online" only when `GET /drivers/me/eligibility` says `eligible: true`. The Driver is told about the decision by a notification. A vehicle managed by an Operator cannot be edited by the Driver at all (`403`), so this applies to self-registered vehicles.

**Request body**

```json
{
  "photos": [
    "https://storage.example.com/deligo/vehicle-photos/1733000000000-front.jpg"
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

> **Note (verified against the code and a live run):** `data.ride` is the whole `Ride` row (no relations), now `status: "ACCEPTED"` with `driverProfileId` and `acceptedAt` set. **Decimal columns are serialised as strings** (`estimatedFare`, `finalFare`, `promoDiscount`: `"27.79"`); distances, durations, coordinates and `zoneSurcharges[].amount` are numbers. `finalFare`, `distanceKm`, `durationMinutes` and the later timestamps are `null` until the ride progresses. `vehicleClass` is the column default (`ECONOMY`) and is not derived from `vehicleType`: do not show it to users. To read the customer, fare breakdown or stops of the ride use `GET /rides/:id` (see [SHARED-RESOURCES.md](SHARED-RESOURCES.md)).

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

> **Always send the measured distance and duration with `COMPLETED`.** Send `actualDistanceKm` and `actualDurationMinutes` (or the `final...` fields). The server does not measure the trip itself: without a distance the fare is computed on **1 km**, and without a duration on **10 minutes** (`actual...` takes precedence over `final...`). The ride is completed and billed with that fare.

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

> **Note (verified against the code and a live run):**
> - `data` is always `{ ride, fareBreakdown }`. `ride` is the whole `Ride` row after the change (same columns as in *Accept a ride*), and `ride.status` equals the status you sent.
> - `fareBreakdown` is `null` for `DRIVER_ARRIVED` and `IN_PROGRESS`. For `COMPLETED` it is the object shown (`FareBreakdown`): **all of its amounts are JSON numbers**, `zoneSurcharges` repeats the zone fees, `promoCode` / `discountAmount` reflect a redeemed promo code, and `grandTotal` equals `ride.finalFare`.
> - **Decimal columns of `ride` are strings** (`estimatedFare`, `finalFare`, `promoDiscount`); do not mix them with the numeric `fareBreakdown` values without parsing. On completion `ride.distanceKm` and `ride.durationMinutes` are replaced by the values used for the final fare (the measured values you sent, or the defaults 1 km / 10 min when none are sent).
> - `fareBreakdown.vehicleClass` comes from the pricing rule of the vehicle type; `ride.vehicleClass` is only the column default.
> - Allowed moves: `ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`. Anything else is `400 BAD_REQUEST` ("Invalid ride status transition"). `COMPLETED` also adds one ride to the Driver's and the Customer's totals, sends the receipt and puts the Driver back online if still eligible.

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
5. `POST /vehicles` and `POST /vehicles/photos` (photos from folder `vehicle-photos`). The API allows this at any time, before or after KYC approval; only dispatch eligibility needs the KYC approval.
6. `GET /drivers/me/eligibility` -> if `eligible` is false, show each `reasons[].message` (switch on `reasons[].code`).
7. **Backend gap:** a newly registered Driver always gets `OPERATOR_ASSOCIATION_MISSING` here, because no API associates a Driver with an Operator yet. Show it as "Waiting for an Operator", do not offer "Go online", and do not treat it as a bug in the app. It is resolved outside the API today.
8. If the Driver later edits the vehicle or its photos, the vehicle returns to `PENDING_REVIEW` and `VEHICLE_NOT_APPROVED` appears until an Admin approves it again.

**Going online.** `PATCH /profile/me` with `{ "isAvailable": true }`. A `403 DRIVER_NOT_ELIGIBLE` carries the reasons in `errorSources[].path`. While online, send `PATCH /rides/location` periodically.

**Serving a ride.** `PATCH /rides/:id/accept` -> `PATCH /rides/:id/status` with `DRIVER_ARRIVED`, then `IN_PROGRESS`, then `COMPLETED` with the measured `actualDistanceKm` and `actualDurationMinutes` (and tolls, waiting time if any; without the measurements the fare is computed on 1 km / 10 minutes). Cancel with `POST /rides/:id/cancel`. Accepting a ride takes the Driver offline; after the ride ends the Driver is put back online only if still eligible, otherwise they must go online again.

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

Which codes can actually occur depends on the deployment's dispatch policy (see [Dispatch policy flags](#dispatch-policy-flags)).

### Dispatch policy flags

Three backend settings decide whether a gap blocks dispatch. All three are **off unless the backend sets them to `true`**; frontend developers do not set them but should know why the reasons differ between environments.

| Backend setting | Effect when `true` | When off |
|---|---|---|
| `REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH` | A vehicle with no registration or insurance document on file blocks dispatch: `VEHICLE_DOCUMENT_MISSING`. | A missing document is not a reason. |
| `REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH` | A vehicle document on file without an expiry date blocks dispatch: `VEHICLE_DOCUMENT_EXPIRY_MISSING`. | The gap is only a warning. |
| `REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH` | An approved Operator without a licence expiry date blocks dispatch: `OPERATOR_LICENCE_EXPIRY_MISSING`. | The gap is only a warning. |

- An expiry date that **is** on file is always enforced, whatever the flags say (`VEHICLE_DOCUMENT_EXPIRED`, `OPERATOR_LICENCE_EXPIRED`, `DRIVER_DOCUMENT_EXPIRED`).
- A missing **driving-licence** expiry always blocks (`DRIVER_DOCUMENT_EXPIRY_MISSING`); it does not depend on a flag.
- **Warnings are not returned by the API.** The server computes the non-blocking gaps, but `GET /drivers/me/eligibility` returns only `reasons` (each with `code` and `message`), so a client cannot show warnings.
- The Operator rules have their own switch, `LOCAL_TEST_BYPASS_OPERATOR_RULES`, described next.

### Local testing without an Operator

The Operator rules (the whole *Operator* row above, plus `VEHICLE_OPERATOR_MISMATCH`) are **always on**. They can be skipped only with the backend environment variable `LOCAL_TEST_BYPASS_OPERATOR_RULES=true`:

- It is an **opt-in local testing flag**, off by default. `NODE_ENV=development` alone does **not** disable the Operator checks (a development server still answers `OPERATOR_ASSOCIATION_MISSING`). The older `REQUIRE_OPERATOR_FOR_DISPATCH` variable is ignored.
- With it on, the server prints a warning at start-up and skips the Operator association and Operator-status checks. KYC, document, vehicle-approval and every other check still apply.
- **Never enable it in production.** The backend refuses to start with `NODE_ENV=production` and this flag set, but do not rely on that: keep it out of every shared or deployed environment's configuration.
- Frontend developers do not set it. Use a seeded Driver instead (`driver.ready@deligo.test`, see the [README](README.md#local-test-accounts)), or ask the backend developer to enable the flag locally.

## E. Permission restrictions

- Driver-only APIs refuse every other role (`403`).
- **Driver-Operator association:** a Driver may be associated with an Operator; when the association is ACTIVE, a newly registered vehicle is created under that Operator (which must be `APPROVED`). **No API creates or ends an association yet** - it is read by the eligibility check only.
- **Driver-vehicle assignment:** registering a vehicle creates the Driver's ACTIVE assignment. A vehicle managed by an Operator **cannot be edited by the Driver** (`403`). One ACTIVE vehicle per driver.
- **Eligibility-controlled operations:** going online, being listed in nearby-driver searches and accepting a ride all re-check eligibility from the database. Going **offline** is always allowed.
- **Rides - what a Driver can do on someone else's ride** (see [SHARED-RESOURCES.md](SHARED-RESOURCES.md#ride-ownership-which-status-you-get) for the full table):
  - `GET /rides` lists only rides assigned to this Driver; `GET /rides/:id` on any other ride answers `404` (same as a missing ride).
  - `PATCH /rides/:id/status` works only on the assigned ride: `403 FORBIDDEN` otherwise.
  - `POST /rides/:id/cancel` and `POST /rides/:id/share` are allowed for the **assigned Driver** (as well as the Customer) and answer `403` for any other ride; `POST /safety/sos` with a `rideId` is allowed on the Driver's own ride and answers `403` otherwise.
  - `PATCH /rides/:id/accept` is the only call that takes a ride that is not yet assigned to the Driver (`REQUESTED` rides).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: driver` on login / forgot / reset.
- **Files:** upload first, then send URLs. KYC documents must come from `kyc-documents`, vehicle photos from `vehicle-photos` (max 5), vehicle documents from `vehicle-documents`.
- **Validation:** `vehicleClass` `ECONOMY|COMFORT|PREMIUM`; `vehicleType` `SUV|Sedan|Hatchback|Micro|Motorcycle|PickupTruck` (case-sensitive); `year` 1990..next year; ISO 8601 for expiry dates; licence plate must be unique.
- **Do not display** `data.message` of `POST /kyc/documents`: it says "7 documents" although five are required (use the outer `message`).
- **Common mistakes:** sending fewer than five KYC documents; using a URL from the wrong upload folder; trying to go online before eligibility; forgetting `X-Auth-Portal`; treating `PENDING_VERIFICATION` as blocked (it is the normal onboarding state).
