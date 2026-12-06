# Driver and KYC

## Navigation

- Module Purpose
- Panels That Use This Module
- KYC Status Transitions
- Admin Review Paths
- Eligibility reason codes, Dispatch policy flags and Local testing without an Operator
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Vehicle Management, File Upload, Operator Onboarding, Fleet Management, Ride Management, Notifications, Common Workflows.

## Module Purpose

Driver and KYC covers the Driver's own data (dashboard, history, online switch), the identity verification (KYC) of Drivers, the Admin review of Drivers and Operators, and the rules that decide whether a Driver may receive rides (eligibility).

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Driver Panel | See the dashboard and trip history, check eligibility, go online or offline, read the required KYC documents, submit and follow KYC. |
| Admin Panel | Review the queue of Drivers and Operators, approve, reject, block and unblock, review driver document sets and decide KYC. |
| Super Admin Panel | Everything the Admin Panel can do. |
| TVDE Operator Panel | The Operator's own application is reviewed through the same Admin APIs (see Operator Onboarding). |

## KYC Status Transitions

Driver `kycStatus` values: `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED`. Document set `verificationStatus` values: `PENDING`, `APPROVED`, `REJECTED`, `SUSPENDED`, `TEMPORARILY_BLOCKED`. Account status values: `ACTIVE`, `PENDING_VERIFICATION`, `SUSPENDED`, `DEACTIVATED`.

| Action | Document set | Driver `kycStatus` | Account status |
|---|---|---|---|
| Driver submits documents (also when already approved) | `PENDING` | `UNDER_REVIEW` | `PENDING_VERIFICATION` |
| Admin approves | `APPROVED` | `APPROVED` | `ACTIVE` |
| Admin rejects | `REJECTED` | `REJECTED` | `PENDING_VERIFICATION` |
| Admin suspends or blocks through a document review | `SUSPENDED` or `TEMPORARILY_BLOCKED` | `SUSPENDED` | `SUSPENDED` |
| Admin blocks with *Block a Driver / Operator* | unchanged flow, saved to restore later | `SUSPENDED` | `SUSPENDED` |
| Admin unblocks | restored to the saved status | restored to the saved status | restored to the saved status |

Approval and rejection never lift a suspension or deactivation: those accounts answer `409`.

## Admin Review Paths

The backend offers two ways to review a Driver. Both lead to the same states, and both notify the Driver.

| Path | APIs | Use it when |
|---|---|---|
| Unified user review | *Pending reviews*, then *Approve*, *Reject*, *Block*, *Unblock* (`/kyc/:id/...-user`) | You review Drivers and Operators in one queue. The id is the user id. |
| Driver document review | *Driver document sets awaiting review* or *Driver profiles awaiting KYC decision*, then *Review a driver document set* or *Decide a driver's KYC* | You work on driver documents only. The ids are the document set id and the driver profile id. |

Do not mix ids between the two paths: the unified path uses the **user** id, the document path uses the **document** id, and the profile path uses the **driver profile** id.

## Eligibility reason codes

`GET /drivers/me/eligibility` and `DRIVER_NOT_ELIGIBLE` errors use stable codes. Switch on the code, show the message.

| Area | Codes |
|---|---|
| Account | `USER_NOT_FOUND`, `USER_NOT_DRIVER`, `USER_NOT_ACTIVE`, `USER_SUSPENDED`, `DRIVER_PROFILE_MISSING`, `DRIVER_PROFILE_DELETED`, `DRIVER_SUSPENDED`, `DRIVER_BLOCKED`, `KYC_NOT_APPROVED` |
| Documents | `DRIVER_DOCUMENTS_MISSING`, `DRIVER_DOCUMENTS_PENDING`, `DRIVER_DOCUMENTS_REJECTED`, `DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING` |
| Operator | `OPERATOR_ASSOCIATION_MISSING`, `OPERATOR_ASSOCIATION_PENDING`, `OPERATOR_ASSOCIATION_REJECTED`, `OPERATOR_ASSOCIATION_SUSPENDED`, `OPERATOR_ASSOCIATION_TERMINATED`, `OPERATOR_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `OPERATOR_LICENCE_MISSING`, `OPERATOR_LICENCE_EXPIRED`, `OPERATOR_LICENCE_EXPIRY_MISSING` |
| Vehicle | `VEHICLE_ASSIGNMENT_MISSING`, `VEHICLE_ASSIGNMENT_NOT_ACTIVE`, `ASSIGNMENT_CONFLICT`, `VEHICLE_NOT_APPROVED`, `VEHICLE_SUSPENDED`, `VEHICLE_OPERATOR_MISMATCH`, `VEHICLE_DOCUMENT_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`, `VEHICLE_DOCUMENT_EXPIRY_MISSING` |
| Per request | `VEHICLE_TYPE_MISMATCH` (the driver's vehicle type does not fit the ride), `DRIVER_HAS_ACTIVE_RIDE` |

Which codes can actually occur depends on the deployment's dispatch policy (see Dispatch policy flags).

## Dispatch policy flags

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

## Local testing without an Operator

The Operator rules (the whole *Operator* row above, plus `VEHICLE_OPERATOR_MISMATCH`) are **always on**. They can be skipped only with the backend environment variable `LOCAL_TEST_BYPASS_OPERATOR_RULES=true`:

- It is an **opt-in local testing flag**, off by default. `NODE_ENV=development` alone does **not** disable the Operator checks (a development server still answers `OPERATOR_ASSOCIATION_MISSING`). The older `REQUIRE_OPERATOR_FOR_DISPATCH` variable is ignored.
- With it on, the server prints a warning at start-up and skips the Operator association and Operator-status checks. KYC, document, vehicle-approval and every other check still apply.
- **Never enable it in production.** The backend refuses to start with `NODE_ENV=production` and this flag set, but do not rely on that: keep it out of every shared or deployed environment's configuration.
- Frontend developers do not set it. Use a seeded Driver instead (`driver.ready@deligo.test`, see the Local test accounts (see Getting Started)), or ask the backend developer to enable the flag locally.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| My driver dashboard | GET | `/api/v1/drivers/me` | Driver Panel |
| Am I eligible to receive rides? | GET | `/api/v1/drivers/me/eligibility` | Driver Panel |
| My trip history | GET | `/api/v1/drivers/me/history` | Driver Panel |
| Update my profile / go online or offline (Driver) | PATCH | `/api/v1/profile/me` | Driver Panel |
| KYC - list required documents | GET | `/api/v1/kyc/requirements` | All panels (public endpoint) |
| KYC - my status | GET | `/api/v1/kyc/status` | Driver Panel |
| KYC - submit all documents | POST | `/api/v1/kyc/documents` | Driver Panel |
| KYC - my submitted documents | GET | `/api/v1/kyc/documents/me` | Driver Panel |
| Pending reviews (Drivers and Operators) | GET | `/api/v1/kyc/pending` | Admin Panel, Super Admin Panel |
| Approve a Driver / Operator | PATCH | `/api/v1/kyc/:id/accept-user` | Admin Panel, Super Admin Panel |
| Reject a Driver / Operator | PATCH | `/api/v1/kyc/:id/reject-user` | Admin Panel, Super Admin Panel |
| Block a Driver / Operator | PATCH | `/api/v1/kyc/:id/block-user` | Admin Panel, Super Admin Panel |
| Unblock a Driver / Operator | PATCH | `/api/v1/kyc/:id/unblock-user` | Admin Panel, Super Admin Panel |
| Driver document sets awaiting review | GET | `/api/v1/kyc/documents/pending` | Admin Panel, Super Admin Panel |
| All driver document sets | GET | `/api/v1/kyc/documents/all` | Admin Panel, Super Admin Panel |
| Review a driver document set | PATCH | `/api/v1/kyc/documents/:id/review` | Admin Panel, Super Admin Panel |
| Driver profiles awaiting KYC decision | GET | `/api/v1/kyc/profiles/pending` | Admin Panel, Super Admin Panel |
| Decide a driver's KYC | PATCH | `/api/v1/kyc/profiles/:driverProfileId/review` | Admin Panel, Super Admin Panel |

## API Reference

### My driver dashboard

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me` |
| **Purpose** | Loads everything the Driver app needs on its home screen: profile, KYC documents and current vehicle. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Requires a driver profile (`404` otherwise).
- The response contains the user's `fcmToken`. Do not show or log it.

**Frontend integration notes (recommendations)**

- Call it after sign-in and after any KYC or vehicle change. Combine it with *Am I eligible to receive rides?* to decide whether to show "Go online".

Related Documentation: API Error Handling.

### Am I eligible to receive rides?

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me/eligibility` |
| **Purpose** | Tells the Driver whether they can go online and accept rides, and if not, why. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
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
    ],
    "warnings": []
  }
}
```

> **Note:** `message` is "Driver is eligible for dispatch" when `eligible` is true.
>
> `warnings` lists non-blocking gaps. `OPERATOR_ASSOCIATION_TERMINATION_REQUESTED` means a
> termination was requested but the association is still operational until the other party or an
> administrator confirms it.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Reads the database, not the Driver's online switch. `eligible` is true only when no blocking reason exists.
- `qualified` ignores context that depends on a particular request (an active ride, a vehicle type that does not fit a ride). `isAvailable` is the current online flag.
- The set of reasons that can occur depends on backend dispatch settings (see Dispatch policy flags).

**Side effects**

- Each call is checked against the database with trigger `MANUAL_CHECK`. A change in standing eligibility is written to the driver's eligibility history (an unchanged state writes nothing).
- If the driver is no longer `qualified`, this call also switches the driver offline and cancels any pending resume-online flag, even though it is a read.

**Frontend integration notes (recommendations)**

- Map each reason `code` to a friendly message and a next action (for example `KYC_NOT_APPROVED` opens the KYC screen, `VEHICLE_NOT_APPROVED` opens the vehicle screen).
- Re-check after KYC submission, vehicle edits, and notifications about reviews.

Related Documentation: API Error Handling.

### My trip history

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/drivers/me/history` |
| **Purpose** | Lists the Driver's finished rides (completed and cancelled). |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 10, max 100. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 03 - Driver Panel › Dashboard and eligibility › My trip history |

Completed and cancelled rides of the Driver, newest first. Pagination is in `data.pagination` (not in `meta`).

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `page` | integer | No | Positive integer. Default 1. |
| `limit` | integer | No | Positive integer, at most 100. Default 10. |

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
        "estimatedFare": 9.03,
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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | `page` / `limit` not positive integers, or `limit` > 100. |
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- `page` and `limit` must be positive integers and `limit` at most 100; otherwise the request fails validation (`422`).

**Business rules (backend)**

- Only `COMPLETED` and `CANCELLED` rides, newest first. Active rides are not listed; use *List rides* for those.
- The `customer` block holds only the first name, last name and rating, and `vehicleClass` is always `ECONOMY` (see Ride Management).

**Frontend integration notes (recommendations)**

- Use `data.pagination.hasNextPage` for infinite scroll.

Related Documentation: API Error Handling.

### Update my profile / go online or offline (Driver)

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/profile/me` |
| **Purpose** | Changes the Driver's name or position, and switches the Driver online or offline. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Profile and availability › Update my profile / go online or offline (Driver) |

Updates the Driver profile. `isAvailable: true` (go online) is refused unless the driver is eligible (see *Am I eligible*); going offline is always allowed. The phone number is not editable (`422`).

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

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `firstName` | string | No | Not empty. |
| `lastName` | string | No | Not empty. |
| `isAvailable` | boolean | No | `true` goes online (needs eligibility), `false` goes offline. |
| `currentLatitude` | number | No | Any number. The backend does not check the -90..90 range here. |
| `currentLongitude` | number | No | Any number. The backend does not check the -180..180 range here. |
| `phone` | not allowed | No | Sending `phone` fails with `422`; the phone is a sign-in identifier. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `DRIVER_NOT_ELIGIBLE` | Going online while not eligible: `errorSources[].path` lists the eligibility reason codes. |
| 422 | `VALIDATION_ERROR` | `phone` sent (never editable) or a wrongly typed field. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Going online runs the full eligibility check first. If the Driver is not eligible, the request fails with `403 DRIVER_NOT_ELIGIBLE` and **nothing is changed**.
- Going offline is always allowed and does not touch a running ride.
- The same endpoint serves Customers (different body, see User and Profile). The backend picks the schema from the signed-in role.

**Frontend integration notes (recommendations)**

- Use `PATCH /rides/location` or the socket for continuous location updates; this call is for the online switch.
- After `403 DRIVER_NOT_ELIGIBLE`, show the reasons from *Am I eligible to receive rides?*.

Related Documentation: API Error Handling.

### KYC - list required documents

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/requirements` |
| **Purpose** | Tells the app which documents a Driver has to submit. |
| **Used by** | All panels (public endpoint) |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | None |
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

**Business rules (backend)**

- Public endpoint (no token). The list is fixed in the backend: five documents, only `DRIVING_LICENSE` needs an expiry date (`requiresExpiry: true`).

**Frontend integration notes (recommendations)**

- Build the upload form from this list instead of hard-coding labels.

### KYC - my status

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/status` |
| **Purpose** | Shows where the Driver stands in the verification process. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- `kycStatus` is one of `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED`. See KYC Status Transitions.

**Frontend integration notes (recommendations)**

- Show a stepper: not submitted, under review, approved, or rejected with the reason.

Related Documentation: API Error Handling.

### KYC - submit all documents

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/kyc/documents` |
| **Purpose** | Submits the five required documents for review. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › KYC onboarding › KYC - submit all documents |

Submits **all five** documents at once (no partial submissions). Each `documentUrl` must be a URL returned by the upload API with `folder=kyc-documents`. Upload each file first with `folder=kyc-documents`. The driving licence should carry an `expiryDate`: submission does not enforce it, but without it the Driver cannot be dispatched (`DRIVER_DOCUMENT_EXPIRY_MISSING`). Only the driving-licence expiry is stored; an `expiryDate` sent on the other four documents is accepted and discarded.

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

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `documents` | array | Yes | Exactly the five required types, each once. |
| `documents[].documentType` | enum | Yes | `DRIVING_LICENSE`, `NATIONAL_ID`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS` or `TAX_ID`. |
| `documents[].documentUrl` | URL | Yes | A URL from the upload API with folder `kyc-documents` (`422` otherwise). |
| `documents[].expiryDate` | ISO 8601 datetime (UTC, `Z`) | No | Stored only for `DRIVING_LICENSE`. Needed for dispatch. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | A document is missing/duplicated, or a URL is not from the `kyc-documents` upload folder. |
| 409 | `CONFLICT` | The account standing does not allow a (re)submission. |
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- A missing type, a duplicate type, or an unknown type fails with `422` (the message lists the missing types).

**Business rules (backend)**

- Needs a driver profile (`404`). A `SUSPENDED` or `DEACTIVATED` account is refused with `409`.
- Resubmission replaces the previous set. The older files are removed from storage in the background (unless re-used).

**Side effects**

- Document set `PENDING`, driver `kycStatus` `UNDER_REVIEW`, account status `PENDING_VERIFICATION`.
- Admins are not notified by a push or socket event (Not verified); they find the driver in *Pending reviews*.

**Frontend integration notes (recommendations)**

- Upload all five files first (folder `kyc-documents`), then send one request.
- Warn an approved Driver that resubmitting takes them out of service until the next approval.
- Do not show the inner `data.message` (it says "7 documents").

Related Documentation: API Error Handling.

### KYC - my submitted documents

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/me` |
| **Purpose** | Shows what the Driver submitted and its review state. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Returns `null` data until documents are submitted. Expiry dates are stored but not returned.

**Frontend integration notes (recommendations)**

- Show the `rejectionReason` and let the Driver resubmit when `verificationStatus` is `REJECTED`.

Related Documentation: API Error Handling.

### Pending reviews (Drivers and Operators)

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/pending` |
| **Purpose** | The review queue for Admins: Drivers and Operators waiting for a decision. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `role` (DRIVER \| TVDE_OPERATOR, optional) - Omit for both.; `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Pending reviews (Drivers and Operators) |

The unified review queue: Drivers with submitted KYC and Operators with a submitted application. The item `id` is the `userId` used by *Approve*, *Reject*, *Block* and *Unblock*.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `role` | enum | No | `DRIVER` or `TVDE_OPERATOR`. Omit for both. |
| `page` | integer | No | 1 or more. Default 1. |
| `limit` | integer | No | 1 to 100. Default 20. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending KYC requests retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1,
    "totalPages": 1
  },
  "data": {
    "items": [
      {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com",
        "phone": null,
        "role": "DRIVER",
        "status": "PENDING_VERIFICATION",
        "createdAt": "2026-12-03T09:00:00.000Z",
        "driverProfile": {
          "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
          "licenseNumber": null,
          "licenseExpiresAt": null,
          "kycStatus": "UNDER_REVIEW",
          "createdAt": "2026-12-03T09:00:00.000Z",
          "document": {
            "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
            "verificationStatus": "PENDING"
          },
          "vehicle": null
        },
        "tvdeOperatorProfile": null
      }
    ]
  }
}
```

Each item is a **user** record (`id` is the user id): `id`, `firstName`, `lastName`, `email`, `phone`, `role`, `status`, `createdAt`, plus one of two profile blocks (the other is `null`):

- `driverProfile` (Drivers): `id`, `licenseNumber`, `licenseExpiresAt`, `kycStatus`, `createdAt`, `document` (the document set: `id`, the five `...Url` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`; or `null`) and `vehicle` (`id`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`).
- `tvdeOperatorProfile` (Operators): `id`, `tradingName`, `legalCompanyName`, `imtLicenceNumber`, `nif`, `contactEmail`, `contactPhone`, `status`, `submittedAt`, `createdAt`, `photoUrl` and `documents[]` (the current version of each uploaded document, see TVDE Operator Panel Guide).

The example shows the document and vehicle blocks shortened. `meta` here also carries `totalPages` (the same number as `totalPage`).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `role` or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Drivers with `kycStatus` `UNDER_REVIEW` or `PENDING_DOCS` and Operators with status `SUBMITTED` or `UNDER_REVIEW`.

**Frontend integration notes (recommendations)**

- Use this list for the main review screen and the four decision buttons that follow. Show Operator items with the business data, and Driver items with documents and vehicle.

Related Documentation: API Error Handling.

### Approve a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/accept-user` |
| **Purpose** | Approves the account after review. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the **user** id (UUID) of the Driver or Operator, from *Pending reviews*. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Approve a Driver / Operator |

Activates the account after a successful review. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC approved successfully",
  "data": {
    "message": "Driver KYC approved successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "ACTIVE"
  }
}
```

`data` is `{ message, userId, role, status }`, and `message` is repeated at the top level. For an Operator the message is "Operator KYC approved successfully". `status` is the account status after the action: `ACTIVE`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 409 | `CONFLICT` | The account is suspended or deactivated: "Cannot approve this account: the account is suspended. It must be unblocked by an administrator first." Unblock it first (*Unblock a Driver / Operator*). |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only `DRIVER` and `TVDE_OPERATOR` users (`400` otherwise). A Driver must have submitted documents; an Operator must have submitted onboarding (`400`).
- A `SUSPENDED` or `DEACTIVATED` account answers `409`: unblock or reactivate it first.

**Side effects**

- Account `ACTIVE`; Driver `kycStatus` `APPROVED` and the document set `APPROVED`; Operator `APPROVED` with its documents `VERIFIED`.
- The applicant gets a `SYSTEM` notification "KYC Approved".

**Frontend integration notes (recommendations)**

- Refresh the queue after the action. The Driver still needs an approved vehicle and an Operator association before they can go online.

Related Documentation: API Error Handling.

### Reject a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/reject-user` |
| **Purpose** | Rejects the application with a reason for the applicant. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the **user** id (UUID), from *Pending reviews*. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Reject a Driver / Operator |

Rejects a submitted application with a reason shown to the applicant (5-500 characters).

**Request body**

```json
{
  "rejectionReason": "The driving licence photo is not readable."
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `rejectionReason` | string | Yes | 5 to 500 characters, trimmed. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC rejected successfully",
  "data": {
    "message": "Driver KYC rejected successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "PENDING_VERIFICATION"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator KYC rejected successfully". `status` is always `PENDING_VERIFICATION`: the account stays unapproved until the applicant resubmits.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 409 | `CONFLICT` | The account is suspended or deactivated ("Cannot reject this account: the account is suspended. It must be unblocked by an administrator first."). |
| 400 | `BAD_REQUEST` | Not a Driver / Operator, or nothing submitted yet. |
| 422 | `VALIDATION_ERROR` | `rejectionReason` shorter than 5 characters. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Same account rules as *Approve*. The account stays `PENDING_VERIFICATION`; the Driver's `kycStatus` becomes `REJECTED` and the Driver is switched offline. An Operator becomes `REJECTED` and can edit and resubmit.

**Side effects**

- The applicant gets a `SYSTEM` notification "KYC Rejected" with the reason.

**Frontend integration notes (recommendations)**

- Require a clear reason; the applicant sees it.

Related Documentation: API Error Handling.

### Block a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/block-user` |
| **Purpose** | Suspends a Driver or Operator account. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the **user** id (UUID). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Block a Driver / Operator |

Blocks the account (suspends it). You cannot block yourself. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver blocked successfully",
  "data": {
    "message": "Driver blocked successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator blocked successfully". `status` is always `SUSPENDED`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- You cannot block yourself (`403`). An already blocked user answers `400`.
- The previous account status is remembered so that *Unblock* can restore it.

**Side effects**

- Account `SUSPENDED`; all the user's sessions are revoked, so the user is signed out everywhere and live sockets are disconnected.
- The user gets a `SECURITY` notification "Account Blocked" (it may not be seen, as sessions are revoked).

**Frontend integration notes (recommendations)**

- Ask for confirmation. The action is immediate.

Related Documentation: API Error Handling.

### Unblock a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/unblock-user` |
| **Purpose** | Lifts a block. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the **user** id (UUID). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Unblock a Driver / Operator |

Lifts a block placed with *Block*. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver unblocked successfully",
  "data": {
    "message": "Driver unblocked successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "ACTIVE"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator unblocked successfully". `status` is the status the account had before it was blocked (kept when it was suspended); it is `PENDING_VERIFICATION` when no earlier status was kept, so it is not always `ACTIVE`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The user must currently be blocked (`400` otherwise).
- The status returned is the one the account had before the block, or `PENDING_VERIFICATION` when none was kept. The KYC and document statuses are restored from their saved previous values.

**Side effects**

- The user gets a `SECURITY` notification "Account Unblocked".

**Frontend integration notes (recommendations)**

- Show the restored status from the response; it is not always `ACTIVE`.

Related Documentation: API Error Handling.

### Driver document sets awaiting review

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/pending` |
| **Purpose** | Lists driver document sets that wait for review (document-centred view). |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Driver document sets awaiting review |

Driver profiles whose document set is `PENDING`. Not paginated. Use `document.id` (the document set id) to review a set, **not** the top-level `id`, which is the driver profile id.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending documents retrieved successfully",
  "data": [
    {
      "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "licenseNumber": null,
      "user": {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com",
        "status": "PENDING_VERIFICATION"
      },
      "document": {
        "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
        "verificationStatus": "PENDING"
      }
    }
  ]
}
```

Each item is a **driver profile**: its top-level `id` is the **driver profile id**, not the document set id. Fields: `id`, `licenseNumber`, `user` (`id`, `firstName`, `lastName`, `email`, `status`) and `document` (`id`, the five `...Url` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`). The **document set id** to use in *Review a driver document set* is `document.id`. The example shows the `document` block shortened.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Driver profiles whose document set is `PENDING`. Not paginated.

**Frontend integration notes (recommendations)**

- Prefer *Pending reviews* for the main queue; use this list when the Admin works on documents only.

Related Documentation: API Error Handling.

### All driver document sets

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/all` |
| **Purpose** | Lists every driver document set, whatever its status. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › All driver document sets |

Every driver profile with a document set, any status. Not paginated.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "All documents retrieved successfully",
  "data": []
}
```

> **Note:** Same item shape as *Driver document sets awaiting review*.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Not paginated; it grows with the number of drivers.

**Frontend integration notes (recommendations)**

- Filter and search in the client, or avoid it for large fleets.

Related Documentation: API Error Handling.

### Review a driver document set

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/documents/:id/review` |
| **Purpose** | Records the decision on a driver's document set. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the document set id (`document.id` from the list). The route does not validate its format; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Review a driver document set |

Records a decision on one document set (`kycDocumentId`, the **document** id, not the user id). A reason is required unless approving. The sample body **rejects** the set; send `verificationStatus: APPROVED` to approve it.

**Request body**

```json
{
  "verificationStatus": "REJECTED",
  "rejectionReason": "Selfie is blurry.",
  "reviewNote": "Ask the driver to re-take it."
}
```

- `verificationStatus`: APPROVED | REJECTED | SUSPENDED | TEMPORARILY_BLOCKED. `rejectionReason` required unless APPROVED.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `verificationStatus` | enum | Yes | `APPROVED`, `REJECTED`, `SUSPENDED` or `TEMPORARILY_BLOCKED`. |
| `rejectionReason` | string | Conditional | Required unless `APPROVED`. |
| `reviewNote` | string | No | Internal note. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reviewed successfully",
  "data": {
    "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
    "verificationStatus": "REJECTED",
    "rejectionReason": "Selfie is blurry.",
    "reviewNote": "Ask the driver to re-take it."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such document set. |
| 400 | `BAD_REQUEST` | The set already has that status. |
| 409 | `CONFLICT` | For `APPROVED` or `REJECTED` only: the driver's account is suspended or deactivated ("... the account is suspended. It must be unblocked by an administrator first."). Suspending (`SUSPENDED`, `TEMPORARILY_BLOCKED`) is always allowed. |
| 422 | `VALIDATION_ERROR` | Missing `rejectionReason`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- A decision equal to the current status answers `400` ("Document set is already ...").
- This is the same decision logic as *Decide a driver's KYC*: it updates the document set, the driver's `kycStatus` and the account status together (see KYC Status Transitions). The Driver is switched offline.
- `SUSPENDED` and `TEMPORARILY_BLOCKED` both suspend the account (`kycStatus` `SUSPENDED`, account `SUSPENDED`) and revoke all sessions.
- A suspended or deactivated account cannot be approved or rejected (`409`), only suspended again.

**Side effects**

- A `SYSTEM` notification (approved or rejected) or a `SECURITY` notification (suspension) goes to the Driver.

**Frontend integration notes (recommendations)**

- Use *Approve a Driver / Operator* when you also review Operators; use this one for a per-document workflow.

Related Documentation: API Error Handling.

### Driver profiles awaiting KYC decision

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/profiles/pending` |
| **Purpose** | Lists driver profiles with submitted documents, with the vehicle, for a decision. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Driver profiles awaiting KYC decision |

Driver profiles with submitted KYC documents.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending KYC profiles retrieved successfully",
  "data": {
    "count": 1,
    "profiles": [
      {
        "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
        "licenseNumber": null,
        "kycStatus": "UNDER_REVIEW",
        "isAvailable": false,
        "averageRating": 5,
        "totalRides": 0,
        "createdAt": "2026-12-03T09:00:00.000Z",
        "user": {
          "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
          "firstName": "João",
          "lastName": "Costa",
          "email": "driver@example.com",
          "phone": null,
          "status": "PENDING_VERIFICATION"
        },
        "document": null,
        "vehicle": null
      }
    ]
  }
}
```

Each profile has `id` (the **driver profile id**), `licenseNumber`, `kycStatus` (`UNDER_REVIEW` or `PENDING_DOCS` in this list), `isAvailable`, `averageRating`, `totalRides`, `createdAt`, `user`, `document` (the document set, or `null`) and `vehicle` (`id`, `vehicleClass`, `vehicleType`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Profiles with `kycStatus` `UNDER_REVIEW` or `PENDING_DOCS`. Not paginated.

**Frontend integration notes (recommendations)**

- Top-level `id` is the driver profile id, the value used in the next call.

Related Documentation: API Error Handling.

### Decide a driver's KYC

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/profiles/:driverProfileId/review` |
| **Purpose** | Approves or rejects a Driver's KYC from the profile view. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `driverProfileId` - the driver profile id (UUID), from *Driver profiles awaiting KYC decision*. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Decide a driver's KYC |

Approves or rejects the Driver's KYC (`driverProfileId`). A rejection needs a 10-500 character reason.

**Request body**

```json
{
  "kycStatus": "APPROVED",
  "reviewNote": "All documents verified."
}
```

- `kycStatus`: APPROVED | REJECTED. `rejectionReason` (10-500 chars) is required when REJECTED.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `kycStatus` | enum | Yes | `APPROVED` or `REJECTED`. |
| `rejectionReason` | string | Conditional | 10 to 500 characters. Required when `REJECTED`. |
| `reviewNote` | string | No | Up to 500 characters. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC reviewed successfully",
  "data": {
    "document": {
      "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
      "verificationStatus": "APPROVED",
      "reviewNote": "All documents verified.",
      "rejectionReason": null
    },
    "profile": {
      "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "kycStatus": "APPROVED",
      "isAvailable": false,
      "vehicle": null
    }
  }
}
```

`data` is `{ document, profile }`. `document` is the full document-set row after the decision. `profile` has the same fields as an item of *Driver profiles awaiting KYC decision* (`user`, `document` and the flattened `vehicle` included), read after the update. Both examples above are shortened.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such driver profile. |
| 400 | `BAD_REQUEST` | The driver has not submitted documents. |
| 409 | `CONFLICT` | The driver's account is suspended or deactivated ("... the account is suspended. It must be unblocked by an administrator first."). |
| 422 | `VALIDATION_ERROR` | `rejectionReason` missing/too short for a rejection. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Needs submitted documents (`400` otherwise). Same effects as *Review a driver document set*.

**Side effects**

- Document set, `kycStatus` and account status change together; the Driver is switched offline and notified; on rejection the account stays `PENDING_VERIFICATION`.

**Frontend integration notes (recommendations)**

- After approval, the Driver still must pass the vehicle and Operator checks (see Am I eligible to receive rides).

Related Documentation: API Error Handling.

## Driver Onboarding Order

A new Driver can go online only after all of these are true:

1. The account exists (sign-up and code verification, see Authentication and Roles).
2. KYC documents are submitted and approved.
3. A vehicle is registered and approved (see Vehicle Management).
4. The Driver has a live Operator association (`ACTIVE`, or `TERMINATION_REQUESTED` while the termination is pending) and an active vehicle assignment. The Driver accepts invitations through `/drivers/me/associations`; see Fleet Management and the Driver–Operator Association documentation.
5. `GET /drivers/me/eligibility` answers `eligible: true`.

## Related Modules

- Vehicle Management: the vehicle and its approval.
- Operator Onboarding: the Operator side of the same review queue.
- Fleet Management: Driver–Operator associations (available in the Part 6 API); vehicle assignments are still not a separate API.
- File Upload: KYC document files (folder `kyc-documents`).
- Notifications: review results.
- Ride Management: eligibility is re-checked when a ride is accepted.

## Frontend Implementation Notes

- Treat `eligible` from the eligibility endpoint as the single source of truth for the "Go online" button.
- Keep the ids straight on admin screens (user id, document id, driver profile id).
- After block, suspension or a rejected KYC, the Driver's sessions end. The app gets `401` and must send the Driver to sign-in, where the status message explains the reason.
