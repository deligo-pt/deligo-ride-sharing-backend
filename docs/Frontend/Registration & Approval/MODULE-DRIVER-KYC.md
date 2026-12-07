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

All approve and reject routes also answer `409 CONFLICT` in these cases. Show the `message` to the Admin.

- **Rejecting an approved Driver.** An approval cannot be withdrawn by rejecting it. To stop a Driver for a compliance or fraud concern, use *Block a Driver / Operator*. Hide the *Reject* action for an approved Driver.
- **Approving an expired document.** The Driver must submit a valid one.
- **Approving or rejecting while the Driver has private documents** (see *submit one private document* below), which these routes cannot show.

## Admin Review Paths

The backend offers two ways to review a Driver. Both lead to the same states, and both notify the Driver.

> **Expiry dates are driver-supplied.** The `...ExpiresAt` fields the Admin lists return are the dates the Driver entered at submission. The backend does not verify them against the document image. Do not present them as verified until the Admin has reviewed the corresponding document (`verificationStatus: APPROVED`). The API does not change its behaviour for this: it returns the stored date whatever the review state.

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
| Operator | `OPERATOR_ASSOCIATION_MISSING`, `OPERATOR_ASSOCIATION_PENDING`, `OPERATOR_ASSOCIATION_SUSPENDED`, `OPERATOR_ASSOCIATION_TERMINATED`, `OPERATOR_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `OPERATOR_LICENCE_EXPIRED`, `OPERATOR_LICENCE_EXPIRY_MISSING` |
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

- The Operator licence expiry is entered by an Admin only (*Set an Operator's licence expiry*); an Operator cannot set it. It is stored in `TvdeOperator.licenceExpiresAt`, which is the only source the eligibility check reads.
- An expiry date that **is** on file is always enforced, whatever the flags say (`VEHICLE_DOCUMENT_EXPIRED`, `OPERATOR_LICENCE_EXPIRED`, `DRIVER_DOCUMENT_EXPIRED`).
- A missing **driving-licence** expiry always blocks (`DRIVER_DOCUMENT_EXPIRY_MISSING`); it does not depend on a flag. New KYC submissions can no longer omit it, so this only affects document sets saved before that rule.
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
| Set an Operator's licence expiry | PATCH | `/api/v1/kyc/operators/:id/licence-expiry` | Admin Panel, Super Admin Panel |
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
- `document`: the submitted document set (`id`, the five `...Url` fields, the four `...ExpiresAt` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`), or `null`. Once documents are submitted it has the same shape as the `document` in *KYC - my status*. Expiry dates: `drivingLicenseExpiresAt` is mandatory for every submission made under the current validation, so a new submission cannot omit it. Legacy document records, saved before that rule, may still have `drivingLicenseExpiresAt: null`; the API preserves and returns that `null` as stored and never fills in a date. `nationalIdExpiresAt`, `proofOfAddressExpiresAt` and `taxIdExpiresAt` are returned too, but **may currently be `null`**: the backend does not yet store an expiry date for those three documents (a valid `expiryDate` sent for them is accepted and discarded). Treat `null` as "no expiry on file". All four are ISO 8601 UTC datetimes or `null`.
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
    ]
  }
}
```

> **Note:** `message` is "Driver is eligible for dispatch" when `eligible` is true.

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

After documents were submitted, `document` is the submitted document set (same shape as *KYC - my submitted documents*):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "KYC status retrieved successfully",
  "data": {
    "isComplete": true,
    "isFullyApproved": false,
    "document": {
      "id": "<uuid>",
      "drivingLicenseUrl": "https://storage.example.com/deligo/kyc-documents/license.jpg",
      "drivingLicenseExpiresAt": "2030-12-31T00:00:00.000Z",
      "nationalIdUrl": "https://storage.example.com/deligo/kyc-documents/national-id.jpg",
      "nationalIdExpiresAt": null,
      "driverSelfieUrl": "https://storage.example.com/deligo/kyc-documents/selfie.jpg",
      "proofOfAddressUrl": "https://storage.example.com/deligo/kyc-documents/proof.jpg",
      "proofOfAddressExpiresAt": null,
      "taxIdUrl": "https://storage.example.com/deligo/kyc-documents/tax.jpg",
      "taxIdExpiresAt": null,
      "verificationStatus": "PENDING",
      "reviewNote": null,
      "rejectionReason": null,
      "reviewedAt": null,
      "createdAt": "2026-12-06T12:20:36.822Z",
      "updatedAt": "2026-12-06T12:20:36.822Z"
    }
  }
}
```

> **Note:** Expiry dates: `drivingLicenseExpiresAt` is mandatory for every submission made under the current validation, so a new submission cannot omit it. Legacy document records, saved before that rule, may still have `drivingLicenseExpiresAt: null`; the API preserves and returns that `null` as stored and never fills in a date. `nationalIdExpiresAt`, `proofOfAddressExpiresAt` and `taxIdExpiresAt` are returned too, but **may currently be `null`**: the backend does not yet store an expiry date for those three documents (a valid `expiryDate` sent for them is accepted and discarded). Treat `null` as "no expiry on file". All four are ISO 8601 UTC datetimes or `null`.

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

Submits **all five** documents at once (no partial submissions). Each `documentUrl` must be a URL returned by the upload API with `folder=kyc-documents`. Upload each file first with `folder=kyc-documents`. The driving licence **must** carry an `expiryDate`: a submission without a valid one is rejected with `422` and nothing is saved. Only the driving-licence expiry is stored; an `expiryDate` sent on the other documents is accepted and discarded (see *Business rules* below).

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
- `expiryDate`: ISO 8601 UTC datetime with a `Z` suffix (for example `2030-12-31T00:00:00Z`). **Required for `DRIVING_LICENSE`**: missing, `null`, empty, date-only (`2030-12-31`), offset (`+01:00`) and impossible dates are all rejected. Optional for the other types; it is stored only for `DRIVING_LICENSE` and accepted but ignored for the other types. A value sent on an optional type is still validated: a malformed value (not a `Z` datetime, date-only, an offset, an impossible date, `null` or empty) is rejected with `422` and nothing is saved.
- A re-submission needs a new licence `expiryDate` too. The new date is stored together with the new file; an old date is never kept.

> **Warning - submitting again demotes the Driver.** Every successful submission, **even from an already approved Driver**, sets the document set to `PENDING`, the driver profile KYC status to `UNDER_REVIEW` and the account status to `PENDING_VERIFICATION`. The Driver is not eligible (cannot go online or accept rides) until an Admin approves the documents again. Only a `SUSPENDED` or `DEACTIVATED` account is refused (`409 CONFLICT`). Warn the user in the app before they re-submit.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `documents` | array | Yes | Exactly the five required types, each once. |
| `documents[].documentType` | enum | Yes | `DRIVING_LICENSE`, `NATIONAL_ID`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS` or `TAX_ID`. |
| `documents[].documentUrl` | URL | Yes | A URL from the upload API with folder `kyc-documents` (`422` otherwise). |
| `documents[].expiryDate` | ISO 8601 datetime (UTC, `Z`) | **Yes for `DRIVING_LICENSE`**, no for the others | Stored only for `DRIVING_LICENSE`. Rejected with `422` when missing, `null`, empty or not a `Z` datetime on the licence. On the other types it may be omitted, but a malformed value that is sent is also rejected with `422`. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "KYC documents submitted successfully",
  "data": {
    "message": "All 7 KYC documents submitted successfully. Your application is now under review.",
    "document": {
      "id": "<uuid>",
      "driverProfileId": "<uuid>",
      "drivingLicenseUrl": "https://storage.example.com/deligo/kyc-documents/license.jpg",
      "drivingLicenseExpiresAt": "2030-12-31T00:00:00.000Z",
      "nationalIdUrl": "https://storage.example.com/deligo/kyc-documents/national-id.jpg",
      "nationalIdExpiresAt": null,
      "driverSelfieUrl": "https://storage.example.com/deligo/kyc-documents/selfie.jpg",
      "proofOfAddressUrl": "https://storage.example.com/deligo/kyc-documents/proof.jpg",
      "proofOfAddressExpiresAt": null,
      "taxIdUrl": "https://storage.example.com/deligo/kyc-documents/tax.jpg",
      "taxIdExpiresAt": null,
      "verificationStatus": "PENDING",
      "previousVerificationStatus": null,
      "reviewNote": null,
      "reviewedAt": null,
      "rejectionReason": null,
      "createdAt": "2026-12-06T12:20:36.822Z",
      "updatedAt": "2026-12-06T12:20:36.822Z"
    }
  }
}
```

> **Note:** Known backend wart: the inner `data.message` says "7 documents" although five are required. Do not display it; use the outer `message`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | A document is missing/duplicated, a URL is not from the `kyc-documents` upload folder, the `DRIVING_LICENSE` `expiryDate` is missing or not an ISO 8601 UTC (`Z`) datetime, or an `expiryDate` sent on any other document is malformed. |
| 409 | `CONFLICT` | The account standing does not allow a (re)submission. |
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- A missing type, a duplicate type, or an unknown type fails with `422` (the message lists the missing types).
- A missing or malformed `DRIVING_LICENSE` `expiryDate` fails with `422`; the error points at `documents[i].expiryDate`.
- A malformed `expiryDate` on an optional document type (`NATIONAL_ID`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS`, `TAX_ID`) also fails with `422`. Omitting it there is fine; a valid one is accepted and discarded.
- A new submission cannot omit the licence expiry. Only legacy document sets saved before this rule can have `drivingLicenseExpiresAt: null`, and the read endpoints return that `null` unchanged.

**Business rules (backend)**

- Needs a driver profile (`404`). A `SUSPENDED` or `DEACTIVATED` account is refused with `409`.
- Resubmission replaces the set these endpoints return. The older files and a version history are kept; these endpoints do not return the older URLs.

**Side effects**

- Document set `PENDING`, driver `kycStatus` `UNDER_REVIEW`, account status `PENDING_VERIFICATION`.
- Admins are not notified by a push or socket event (Not verified); they find the driver in *Pending reviews*.

**Frontend integration notes (recommendations)**

- Upload all five files first (folder `kyc-documents`), then send one request.
- Warn an approved Driver that resubmitting takes them out of service until the next approval.
- Do not show the inner `data.message` (it says "7 documents").

Related Documentation: API Error Handling.

### KYC - upload a private document file

`POST /api/v1/driver-documents/uploads` (Driver only, `multipart/form-data`)

> **Do not switch the KYC screens to private documents yet.** Ride eligibility cannot read them, so a Driver onboarded this way cannot be activated or receive rides. Keep using `POST /upload` and `POST /kyc/documents` until the backend announces otherwise. `POST /upload` is unchanged and stays in use for everything else.

| Field | Value |
| --- | --- |
| `file` | One JPEG, PNG, WEBP or PDF, at most 10 MB. The content must match the type. |
| `documentType` | `DRIVING_LICENCE`, `IDENTITY_DOCUMENT`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS` or `TAX_ID` |
| `role` | `FRONT` or `BACK` for the licence and identity document; `SINGLE` for the other three |

Note the spelling: `DRIVING_LICENCE` and `IDENTITY_DOCUMENT` here, not the `DRIVING_LICENSE` and `NATIONAL_ID` used by `POST /kyc/documents`. The selfie must be an image.

Response `201`, `data`: `storageKey`, `documentType`, `role`, `mimeType`, `sizeBytes`, `contentSha256`. There is no URL. Submit the `storageKey` with *submit one private document*; the file can then be viewed through the download endpoint.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `NO_FILE`, `INVALID_FILE_TYPE`, `INVALID_FILE_CONTENT` | Missing file, disallowed type, or content that does not match |
| 400 / 422 | | Wrong `documentType`, `role` or an extra field |
| 401 / 403 | | Not signed in, account not usable, or not a Driver |
| 404 | | No driver profile |
| 413 | `FILE_TOO_LARGE` | Over 10 MB |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 30 uploads a minute |
| 503 | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage is not configured or not reachable |

### KYC - get a private document download link

`GET /api/v1/driver-documents/files/:fileId/download-url` (the owning Driver, Admin or Super Admin)

`fileId` is the `files[].id` returned by *submit one private document* and *private documents awaiting review*, not a `storageKey`.

Response `200`, `data`: `url`, `expiresAt`. The link works for 120 seconds by default (never more than 300) and anyone holding it can open the file until then, so request it when the user opens the file and do not store, log or share it. PDFs download as attachments; images open inline. Every link issued to an admin is audit-logged.

| Status | `code` | Meaning |
| --- | --- | --- |
| 401 / 403 | | Not signed in, account not usable, or another role |
| 404 | `NOT_FOUND` | No such file, or it is not yours |
| 409 | `LEGACY_FILE` | An older file with no private copy: use the existing KYC document endpoints |
| 422 | `VALIDATION_ERROR` | `fileId` is not an id |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 60 links a minute |
| 503 | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage or its public address is not configured |

### KYC - submit one private document

`POST /api/v1/driver-documents` (Driver only, JSON). Not for production screens yet: see the warning above.

```json
{
  "documentType": "DRIVING_LICENCE",
  "expiresAt": "2031-12-31T00:00:00Z",
  "files": [
    { "role": "FRONT", "storageKey": "<from upload>" },
    { "role": "BACK", "storageKey": "<from upload>" }
  ]
}
```

The licence and identity document need exactly `FRONT` and `BACK`; the other three need exactly `SINGLE`. Each key must be your own upload for that type and side, not submitted before. `expiresAt` is required for the licence.

Response `201`, `data`:

- `record`: `id`, `driverProfileId`, `type`, `version`, `status` (`SUBMITTED`), `isCurrent` (`false`), `expiresAt`, `submittedAt`, `reviewedAt`, `rejectionReason`, `files` (`id`, `role`, `mimeType`, `sizeBytes`).
- `approvalHeld`: `true` when the Driver is already approved. The new document then stays pending and the approved one stays in force.
- `legacyProjection`: `outcome` and `problems`. `RECONCILIATION_REQUIRED` means the documents cannot appear in the older KYC endpoints.

It does not change an approved Driver. A Driver still onboarding moves to `kycStatus` `PENDING_DOCS`, then `UNDER_REVIEW` once all five are in.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `UNKNOWN_FILE` | The key is not your upload for this type and side |
| 409 | `CONFLICT` | File already submitted, or the account is suspended or deactivated |
| 422 | `VALIDATION_ERROR` | Wrong files for the type, or a missing licence expiry |
| 429 | `RATE_LIMIT_EXCEEDED` | Shares the upload limit of 30 a minute |
| 503 | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage is not available |

### KYC - private documents awaiting review

`GET /api/v1/driver-documents/records/pending?page=1&limit=20` (Admin). `data.items` are records as above plus `userId` and `approvalHeld`, oldest first, with the usual `meta`. These do not appear in the older review lists as files.

### KYC - review one private document

`PATCH /api/v1/driver-documents/records/:recordId/review` (Admin)

Body: `{ "decision": "APPROVED" }` or `{ "decision": "REJECTED", "rejectionReason": "5 to 500 characters" }`.

Response `200`, `data`: `outcome` (`APPLIED` or `UNCHANGED` for a repeat), `record`, `approvalHeld`, `legacyProjection`. A decision affects that one document. Approval does not activate the account.

| Status | `code` | Meaning |
| --- | --- | --- |
| 404 | `NOT_FOUND` | No such document |
| 409 | `APPROVAL_HELD` | The Driver is already approved: approving would stop their rides. Disable *Approve* when `approvalHeld` is `true`; rejecting is allowed |
| 409 | `CONFLICT` | Already decided otherwise, expired, a file missing, a newer version exists, a legacy document, or the Driver is suspended |
| 422 | `VALIDATION_ERROR` | Missing or short `rejectionReason` |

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
    "drivingLicenseUrl": "https://storage.example.com/deligo/kyc-documents/license.jpg",
    "drivingLicenseExpiresAt": "2030-12-31T00:00:00.000Z",
    "nationalIdUrl": "https://storage.example.com/deligo/kyc-documents/national-id.jpg",
    "nationalIdExpiresAt": null,
    "driverSelfieUrl": "https://storage.example.com/deligo/kyc-documents/selfie.jpg",
    "proofOfAddressUrl": "https://storage.example.com/deligo/kyc-documents/proof.jpg",
    "proofOfAddressExpiresAt": null,
    "taxIdUrl": "https://storage.example.com/deligo/kyc-documents/tax.jpg",
    "taxIdExpiresAt": null,
    "verificationStatus": "PENDING",
    "reviewNote": null,
    "rejectionReason": null,
    "reviewedAt": null,
    "createdAt": "2026-12-06T12:20:36.822Z",
    "updatedAt": "2026-12-06T12:20:36.822Z"
  }
}
```

**Expiry dates:** `drivingLicenseExpiresAt` is mandatory for every submission made under the current validation, so a new submission cannot omit it. Legacy document records, saved before that rule, may still have `drivingLicenseExpiresAt: null`; the API preserves and returns that `null` as stored and never fills in a date. `nationalIdExpiresAt`, `proofOfAddressExpiresAt` and `taxIdExpiresAt` are returned too, but **may currently be `null`**: the backend does not yet store an expiry date for those three documents (a valid `expiryDate` sent for them is accepted and discarded). Treat `null` as "no expiry on file". All four are ISO 8601 UTC datetimes or `null`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No driver profile. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Returns `null` data until documents are submitted.
- The four `...ExpiresAt` fields are always present in the object. `drivingLicenseExpiresAt` holds a date for every document set submitted under the current validation, but a legacy record may still return `null` for it (returned as stored). The other three may currently be `null`.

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

- `driverProfile` (Drivers): `id`, `licenseNumber`, `licenseExpiresAt`, `kycStatus`, `createdAt`, `document` (the document set: `id`, the five `...Url` fields, the four `...ExpiresAt` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`; or `null`) and `vehicle` (`id`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`).
- `tvdeOperatorProfile` (Operators): `id`, `tradingName`, `legalCompanyName`, `imtLicenceNumber`, `licenceExpiresAt` (the licence expiry an Admin entered with *Set an Operator's licence expiry*, or `null`), `nif`, `contactEmail`, `contactPhone`, `status`, `submittedAt`, `createdAt`, `photoUrl` and `documents[]` (the current version of each uploaded document, see TVDE Operator Panel Guide).

The `...ExpiresAt` dates are driver-supplied and unverified until the document review is complete (see *Admin Review Paths*). The example shows the document and vehicle blocks shortened. `meta` here also carries `totalPages` (the same number as `totalPage`).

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

### Set an Operator's licence expiry

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/operators/:id/licence-expiry` |
| **Purpose** | Records or corrects the expiry date of the Operator's IMT TVDE licence. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the **user** id (UUID) of the Operator, as for *Approve a Driver / Operator*. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`, `Content-Type: application/json` |
| **Postman** | Not added to the collection yet. |

Only an Admin enters this date. The Operator cannot send or change it: the onboarding calls ignore a `licenceExpiresAt` in their body (the field is dropped, the request still succeeds), and the Operator's own responses just show the stored value. Read the date from the licence certificate the Operator uploaded and type it in.

**Request body**

```json
{
  "licenceExpiresAt": "2030-12-31T00:00:00Z"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `licenceExpiresAt` | ISO 8601 datetime, UTC (`Z`) | Yes | For example `2030-12-31T00:00:00Z`. Missing, `null`, empty, date-only (`2030-12-31`), offset (`+01:00`), local time without `Z`, impossible dates (`2030-02-30T00:00:00Z`) and non-strings are rejected with `422`. The date cannot be cleared. |

No other key is accepted: any extra key, such as `licenceIssuedAt` or `status`, makes the request fail with `422` and nothing is saved.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Operator licence expiry updated successfully",
  "data": {
    "message": "Operator licence expiry updated successfully",
    "userId": "b6c7d8e9-f0a1-4b2c-9d4e-5f6071829304",
    "operator": {
      "id": "c7d8e9f0-a1b2-4c3d-8e5f-607182930415",
      "tradingName": "Lisbon Rides Lda",
      "imtLicenceNumber": "IMT-12345",
      "status": "APPROVED",
      "licenceExpiresAt": "2030-12-31T00:00:00.000Z",
      "updatedAt": "2026-12-06T12:20:36.822Z"
    },
    "previousLicenceExpiresAt": null,
    "warning": null
  }
}
```

`data` is `{ message, userId, operator, previousLicenceExpiresAt, warning }`, and `message` is repeated at the top level. `previousLicenceExpiresAt` is the value before this call (`null` when none was on file). `warning` is `null` unless the new date is in the past.

**Past dates are accepted, with a warning.** A date in the past is saved, and the response carries a warning (the other fields are as above):

```json
"licenceExpiresAt": "2020-01-01T00:00:00.000Z",
"warning": "The licence expiry date is in the past. An expired Operator licence blocks dispatch eligibility immediately for every Driver associated with this Operator. Check the date if it was not intended."
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user, or an Operator account that has no Operator profile. |
| 400 | `BAD_REQUEST` | The user is not a `TVDE_OPERATOR` (for example a Driver), or the Operator is still in `DRAFT` ("Operator has not submitted onboarding yet."). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint (Driver, Fleet Manager, Operator, Customer). |
| 422 | `VALIDATION_ERROR` | Invalid `id`, or `licenceExpiresAt` missing, `null` or not an ISO 8601 UTC (`Z`) datetime, or an extra key in the body (`errorSources[]` lists each field). |

**Business rules (backend)**

- `TvdeOperator.licenceExpiresAt` is the only source of truth for the Operator licence expiry. The eligibility check reads this column. `TvdeOperatorDocument.expiresAt` is **not** used for this feature and is not set.
- Allowed Operator statuses: `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED` and `DEACTIVATED`. `DRAFT` is refused (`400`).
- The call changes only `licenceExpiresAt`. It does not change the Operator status, the review or approval fields (`reviewedAt`, `reviewedById`, `lastVerifiedAt`), the account or any document. In particular it does **not** verify the uploaded licence certificate: documents are verified only by *Approve a Driver / Operator*.
- Approving an Operator does not require an expiry date, and approval keeps a date that was entered earlier. An Operator can be approved without one.
- Calling it again replaces the stored date. `previousLicenceExpiresAt` shows what was replaced.
- The date is data an Admin typed in. It is not read from the certificate by the backend.

**Effect on dispatch**

- The eligibility check looks at the licence expiry only for an `APPROVED` Operator. Setting the date on an Operator in another status has no dispatch effect until it is approved.
- A date in the past (or equal to now) gives the reason `OPERATOR_LICENCE_EXPIRED`, which always blocks. It takes effect at the next eligibility check, for **every Driver associated with that Operator**. A mistyped year can take a whole fleet offline, which is why the warning is returned.
- An `APPROVED` Operator with no date gives `OPERATOR_LICENCE_EXPIRY_MISSING`, which blocks only when `REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH` is on (see *Dispatch policy flags*).

**Side effects**

- None for the user: no notification is sent and the status does not change.
- The action is written to the server log (admin id, Operator id, old and new date). There is no audit table and `reviewedById` is not touched, so the Admin who set the date cannot be shown in any API.

**Frontend integration notes (recommendations)**

- Show the current `licenceExpiresAt` from *Pending reviews* (Operator items) next to the licence certificate, and call this endpoint from the review screen.
- Show `warning` to the Admin when it is not `null`, and ask for confirmation before keeping a past date.
- Treat the date as entered by an Admin, not verified against the certificate.

**Not the same as the other Operator document expiries**

- This endpoint sets the **IMT licence** expiry, stored in `TvdeOperator.licenceExpiresAt`. It is the only IMT expiry source, and it is entered by an Admin. New IMT certificate document versions created through the onboarding flow never write `TvdeOperatorDocument.expiresAt`. Historical migrated `IMT_LICENCE_CERTIFICATE` rows may contain a copied expiry value, which is not authoritative and must be ignored; a future reminder job must explicitly exclude those rows.
- The Operator's other documents (ID front and back, proof of registered address, company registration certificate, IBAN proof) can carry an optional `expiresAt` that the **Operator** enters when uploading them (see *Document expiry dates* in Operator Onboarding). It is self-declared, is not changed by this endpoint, and is shown in `tvdeOperatorProfile.documents[].expiresAt` of *Pending reviews*. The Admin cannot edit it, only reject the document.
- The dispatch eligibility check reads only `licenceExpiresAt`. The other document expiries do not affect dispatch.

Related Documentation: Operator Onboarding, API Error Handling.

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

Each item is a **driver profile**: its top-level `id` is the **driver profile id**, not the document set id. Fields: `id`, `licenseNumber`, `user` (`id`, `firstName`, `lastName`, `email`, `status`) and `document` (`id`, the five `...Url` fields, the four `...ExpiresAt` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`). The expiry fields are `null` when no date is stored; today only `drivingLicenseExpiresAt` is filled by submission. The **document set id** to use in *Review a driver document set* is `document.id`. The `...ExpiresAt` dates are driver-supplied and unverified until the document review is complete (see *Admin Review Paths*). The example shows the `document` block shortened.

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

> **Note:** Same item shape as *Driver document sets awaiting review*, including the four `...ExpiresAt` fields on `document`. The `...ExpiresAt` dates are driver-supplied and unverified until the document review is complete (see *Admin Review Paths*).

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

Each profile has `id` (the **driver profile id**), `licenseNumber`, `kycStatus` (`UNDER_REVIEW` or `PENDING_DOCS` in this list), `isAvailable`, `averageRating`, `totalRides`, `createdAt`, `user`, `document` (the document set, including the four `...ExpiresAt` fields, or `null`) and `vehicle` (`id`, `vehicleClass`, `vehicleType`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`). The `...ExpiresAt` dates are driver-supplied and unverified until the document review is complete (see *Admin Review Paths*).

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
4. The Driver has an active Operator association and an active vehicle assignment (no API creates the association today, see Fleet Management).
5. `GET /drivers/me/eligibility` answers `eligible: true`.

## Related Modules

- Vehicle Management: the vehicle and its approval.
- Operator Onboarding: the Operator side of the same review queue.
- Fleet Management: Driver-Operator associations and assignments (not available in the API).
- File Upload: KYC document files (folder `kyc-documents`).
- Notifications: review results.
- Ride Management: eligibility is re-checked when a ride is accepted.

## Frontend Implementation Notes

- Treat `eligible` from the eligibility endpoint as the single source of truth for the "Go online" button.
- Keep the ids straight on admin screens (user id, document id, driver profile id).
- After block, suspension or a rejected KYC, the Driver's sessions end. The app gets `401` and must send the Driver to sign-in, where the status message explains the reason.
