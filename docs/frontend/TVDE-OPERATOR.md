# TVDE Operator Panel

Postman folder: **04 - TVDE Operator Panel** (sign-in: *01 - Shared Authentication*, `portal=operator`).

## A. Overview

- **Purpose:** a TVDE Operator is the **licensed business** that owns drivers and vehicles. Today the panel covers sign-up and the onboarding/approval application.
- **Role:** `TVDE_OPERATOR`.
- **Capabilities available in the API:** sign-up/sign-in, the six-step onboarding application, shared APIs (profile, notifications, support, uploads).
- **Not available yet:** managing drivers, vehicles, Fleet Managers or earnings. There are no such endpoints.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | `POST /auth/operator/signup` (`{ email, password }`) -> `POST /auth/verify-otp` (`201`) |
| Resend code | `POST /auth/operator/resend-otp` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: operator` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: operator` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_operator`, **shared with Fleet Managers** (same portal).
- A new Operator account is `PENDING_VERIFICATION` and can use onboarding until an Admin approves it.

## C. API reference

### The Operator record

Every onboarding response is built from the `TvdeOperator` row (and, in steps 1 and 5, its documents). Nothing is hidden from the owner: internal review fields such as `adminNote`, `suspensionReason` and `reviewedById` are returned too (normally `null` for the owner) - do not show them in the UI.

| Field | Type | Meaning |
|---|---|---|
| `id`, `userId` | uuid | The Operator record and its owner account. |
| `tradingName`, `legalCompanyName`, `companyRegistrationNum` | string or null | Business names and registration number. |
| `nif`, `imtLicenceNumber` | string or null | Tax number and IMT licence number (each unique among Operators). |
| `licenceIssuedAt`, `licenceExpiresAt` | ISO date or null | Licence validity (not set by the onboarding calls). |
| `contactEmail`, `contactPhone`, `photoUrl` | string or null | Contact data (step 2) and the photo (step 5). |
| `latitude`, `longitude` | number or null | Location (step 3). |
| `street`, `city`, `district`, `state`, `postalCode`, `country` | string or null | Address (step 3). |
| `accountHolderName`, `iban` | string or null | Bank details (step 4). |
| `signerType` | `MYSELF` \| `AUTHORIZED_REPRESENTATIVE` or null | Who signed (step 6). |
| `representativeName`, `representativeEmail`, `representativePhone`, `representativeRole`, `representativeIdNumber` | string or null | Authorised representative (step 6). |
| `signatureUrl` | string or null | The uploaded signature image (step 6). |
| `termsAcceptedAt`, `privacyAcceptedAt` | ISO date or null | Set at submission (step 6). |
| `status` | `DRAFT` \| `SUBMITTED` \| `UNDER_REVIEW` \| `APPROVED` \| `REJECTED` \| `SUSPENDED` \| `DEACTIVATED` | Application state. The steps can be edited only in `DRAFT` or `REJECTED`. |
| `previousStatus`, `rejectionReason`, `suspensionReason`, `adminNote` | string or null | Review data written by an Admin. |
| `submittedAt`, `reviewedAt`, `lastVerifiedAt`, `nextReverificationAt` | ISO date or null | Lifecycle timestamps. |
| `reviewedById` | uuid or null | The reviewing Admin. |
| `createdAt`, `updatedAt` | ISO date | Record timestamps. |
| `documents[]` (steps 1 and 5 only) | array | `id`, `operatorId`, `type` (`COMPANY_REGISTRATION_CERTIFICATE`, `NIF_CERTIFICATE`, `IMT_LICENCE_CERTIFICATE`, `PROOF_OF_REGISTERED_ADDRESS`, `REPRESENTATIVE_AUTHORITY`, `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `IBAN_PROOF`, `OPERATOR_LIABILITY_INSURANCE`, `OTHER`), `fileUrl`, `version`, `isCurrent`, `status` (`SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`), `issuedAt`, `expiresAt`, `uploadedById`, `submittedAt`, `reviewedById`, `reviewedAt`, `rejectionReason`, `createdAt`, `updatedAt`. |

### 1. Onboarding status

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/operator/onboarding/status` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 1. Onboarding status |

Returns the Operator record and which onboarding steps are complete. Sign in with the **operator** portal first. Run this between steps to see progress.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding status retrieved successfully",
  "data": {
    "operator": {
      "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
      "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
      "tradingName": "Lisboa Rides Lda",
      "legalCompanyName": "Lisboa Rides, Lda.",
      "companyRegistrationNum": null,
      "nif": "123456789",
      "imtLicenceNumber": "IMT-12345",
      "licenceIssuedAt": null,
      "licenceExpiresAt": null,
      "contactEmail": "contact@lisboarides.example",
      "contactPhone": "+351211234567",
      "photoUrl": null,
      "latitude": null,
      "longitude": null,
      "street": null,
      "city": null,
      "district": null,
      "state": null,
      "postalCode": null,
      "country": null,
      "accountHolderName": null,
      "iban": null,
      "signerType": null,
      "representativeName": null,
      "representativeEmail": null,
      "representativePhone": null,
      "representativeRole": null,
      "representativeIdNumber": null,
      "signatureUrl": null,
      "termsAcceptedAt": null,
      "privacyAcceptedAt": null,
      "status": "DRAFT",
      "previousStatus": null,
      "rejectionReason": null,
      "suspensionReason": null,
      "adminNote": null,
      "submittedAt": null,
      "reviewedAt": null,
      "lastVerifiedAt": null,
      "nextReverificationAt": null,
      "reviewedById": null,
      "createdAt": "2026-12-03T09:00:00.000Z",
      "updatedAt": "2026-12-03T09:10:00.000Z",
      "documents": []
    },
    "completedSteps": {
      "business": true,
      "location": false,
      "bank": false,
      "documents": false,
      "submitted": false
    }
  }
}
```

> **Note (verified against the code and a live run):** `data.operator` is the whole `TvdeOperator` row (every column of the [record table](#the-operator-record)) plus `documents` (the **current** version of each uploaded document type; an empty array until step 5). `data.completedSteps` has five booleans. Columns not filled yet are `null`. The example is taken after step 2, so `business` is `true` and the rest are `false`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Operator profile not found. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 2. Save business details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/business` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 2. Save business details |

Saves the trading name, IMT licence number and NIF (both must be unique among Operators, so the request generates new sample values each time it runs). Allowed only while the application is editable (status `DRAFT` or `REJECTED`), otherwise `403`.

**Request body**

```json
{
  "tradingName": "Lisboa Rides Lda",
  "legalCompanyName": "Lisboa Rides, Lda.",
  "imtLicenceNumber": "IMT-12345",
  "nif": "123456789",
  "contactEmail": "contact@lisboarides.example",
  "contactPhone": "+351211234567"
}
```

- Required: `tradingName`, `imtLicenceNumber`, `nif`.
- Optional: `legalCompanyName`, `contactEmail` (e-mail or empty string), `contactPhone`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Business details updated successfully",
  "data": {
    "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "tradingName": "Lisboa Rides Lda",
    "legalCompanyName": "Lisboa Rides, Lda.",
    "companyRegistrationNum": null,
    "nif": "123456789",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": null,
    "licenceExpiresAt": null,
    "contactEmail": "contact@lisboarides.example",
    "contactPhone": "+351211234567",
    "photoUrl": null,
    "latitude": null,
    "longitude": null,
    "street": null,
    "city": null,
    "district": null,
    "state": null,
    "postalCode": null,
    "country": null,
    "accountHolderName": null,
    "iban": null,
    "signerType": null,
    "representativeName": null,
    "representativeEmail": null,
    "representativePhone": null,
    "representativeRole": null,
    "representativeIdNumber": null,
    "signatureUrl": null,
    "termsAcceptedAt": null,
    "privacyAcceptedAt": null,
    "status": "DRAFT",
    "previousStatus": null,
    "rejectionReason": null,
    "suspensionReason": null,
    "adminNote": null,
    "submittedAt": null,
    "reviewedAt": null,
    "lastVerifiedAt": null,
    "nextReverificationAt": null,
    "reviewedById": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:10:00.000Z"
  }
}
```

> **Note (verified):** `data` is the **flat** `TvdeOperator` row (the same columns as `data.operator` in step 1) **without** `documents` and without `completedSteps`. `imtLicenceNumber` and `nif` are the values you sent (unique among Operators).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 409 | `CONFLICT` | An operator with this NIF / licence number already exists. |
| 422 | `VALIDATION_ERROR` | Missing required field. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 3. Save business location

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/location` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 3. Save business location |

Saves the registered business address and coordinates.

**Request body**

```json
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "street": "Rua Augusta 100",
  "city": "Lisboa",
  "district": "Lisboa",
  "state": "Lisboa",
  "postalCode": "1100-053",
  "country": "Portugal"
}
```

- Required: `latitude`, `longitude`, `street`, `postalCode`, `country`. Optional: `city`, `district`, `state`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Location details updated successfully",
  "data": {
    "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "tradingName": "Lisboa Rides Lda",
    "legalCompanyName": "Lisboa Rides, Lda.",
    "companyRegistrationNum": null,
    "nif": "123456789",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": null,
    "licenceExpiresAt": null,
    "contactEmail": "contact@lisboarides.example",
    "contactPhone": "+351211234567",
    "photoUrl": null,
    "latitude": 38.7223,
    "longitude": -9.1393,
    "street": "Rua Augusta 100",
    "city": "Lisboa",
    "district": "Lisboa",
    "state": "Lisboa",
    "postalCode": "1100-053",
    "country": "Portugal",
    "accountHolderName": null,
    "iban": null,
    "signerType": null,
    "representativeName": null,
    "representativeEmail": null,
    "representativePhone": null,
    "representativeRole": null,
    "representativeIdNumber": null,
    "signatureUrl": null,
    "termsAcceptedAt": null,
    "privacyAcceptedAt": null,
    "status": "DRAFT",
    "previousStatus": null,
    "rejectionReason": null,
    "suspensionReason": null,
    "adminNote": null,
    "submittedAt": null,
    "reviewedAt": null,
    "lastVerifiedAt": null,
    "nextReverificationAt": null,
    "reviewedById": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:10:00.000Z"
  }
}
```

> **Note (verified):** `data` is the **flat** `TvdeOperator` row **without** `documents`. `latitude` and `longitude` are numbers.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Coordinates out of range or missing address fields. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 4. Save bank details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/bank` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 4. Save bank details |

Saves the payout account. The IBAN is normalised (spaces removed, upper-cased) and format-checked.

**Request body**

```json
{
  "accountHolderName": "Lisboa Rides Lda",
  "iban": "PT50 0002 0123 1234 5678 9015 4"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Bank details updated successfully",
  "data": {
    "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "tradingName": "Lisboa Rides Lda",
    "legalCompanyName": "Lisboa Rides, Lda.",
    "companyRegistrationNum": null,
    "nif": "123456789",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": null,
    "licenceExpiresAt": null,
    "contactEmail": "contact@lisboarides.example",
    "contactPhone": "+351211234567",
    "photoUrl": null,
    "latitude": 38.7223,
    "longitude": -9.1393,
    "street": "Rua Augusta 100",
    "city": "Lisboa",
    "district": "Lisboa",
    "state": "Lisboa",
    "postalCode": "1100-053",
    "country": "Portugal",
    "accountHolderName": "Lisboa Rides Lda",
    "iban": "PT50000201231234567890154",
    "signerType": null,
    "representativeName": null,
    "representativeEmail": null,
    "representativePhone": null,
    "representativeRole": null,
    "representativeIdNumber": null,
    "signatureUrl": null,
    "termsAcceptedAt": null,
    "privacyAcceptedAt": null,
    "status": "DRAFT",
    "previousStatus": null,
    "rejectionReason": null,
    "suspensionReason": null,
    "adminNote": null,
    "submittedAt": null,
    "reviewedAt": null,
    "lastVerifiedAt": null,
    "nextReverificationAt": null,
    "reviewedById": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:10:00.000Z"
  }
}
```

> **Note (verified):** `data` is the **flat** `TvdeOperator` row **without** `documents`. The `iban` is returned to its owner as saved.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Invalid IBAN format. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 5. Save documents

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/documents` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 5. Save documents |

Attaches uploaded documents. Every value must be a URL returned by the upload API (upload first). Upload with `uploadFolder=fleet-documents` as a convention: the server only checks that the URL is from our storage and does **not** check the folder, so a URL from another folder is also accepted here. At least one field is required; you may send them over several calls. For a quick test the same `uploadedFileUrl` is used for each.

**Request body**

```json
{
  "photoUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "imtLicenceCertificateUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "representativeIdFrontUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "representativeIdBackUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "proofOfRegisteredAddressUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "companyRegistrationCertificateUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "ibanProofUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg"
}
```

- All seven fields are optional individually, but at least one must be present.

**Documents and versions**

- Each document field is one document type. Sending a URL for a type that already has a document stores it as a **new version** (`version` 2, 3, ...) and marks the previous one `SUPERSEDED`. Only the current version (`isCurrent: true`) is returned in `documents[]` and counts for `completedSteps.documents` and the submission check. Sending the same URL again for the current version changes nothing.
- A document's `status` is one of `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`. A new upload starts as `SUBMITTED`.
- When you submit again after a rejection, the current documents that were `REJECTED` or `RESUBMISSION_REQUIRED` go back to `SUBMITTED` together with the application.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents updated successfully",
  "data": {
    "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "tradingName": "Lisboa Rides Lda",
    "legalCompanyName": "Lisboa Rides, Lda.",
    "companyRegistrationNum": null,
    "nif": "123456789",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": null,
    "licenceExpiresAt": null,
    "contactEmail": "contact@lisboarides.example",
    "contactPhone": "+351211234567",
    "photoUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
    "latitude": 38.7223,
    "longitude": -9.1393,
    "street": "Rua Augusta 100",
    "city": "Lisboa",
    "district": "Lisboa",
    "state": "Lisboa",
    "postalCode": "1100-053",
    "country": "Portugal",
    "accountHolderName": "Lisboa Rides Lda",
    "iban": "PT50000201231234567890154",
    "signerType": null,
    "representativeName": null,
    "representativeEmail": null,
    "representativePhone": null,
    "representativeRole": null,
    "representativeIdNumber": null,
    "signatureUrl": null,
    "termsAcceptedAt": null,
    "privacyAcceptedAt": null,
    "status": "DRAFT",
    "previousStatus": null,
    "rejectionReason": null,
    "suspensionReason": null,
    "adminNote": null,
    "submittedAt": null,
    "reviewedAt": null,
    "lastVerifiedAt": null,
    "nextReverificationAt": null,
    "reviewedById": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:10:00.000Z",
    "documents": [
      {
        "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
        "operatorId": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
        "type": "COMPANY_REGISTRATION_CERTIFICATE",
        "fileUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
        "version": 1,
        "isCurrent": true,
        "status": "SUBMITTED",
        "issuedAt": null,
        "expiresAt": null,
        "uploadedById": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "submittedAt": "2026-12-03T09:10:00.000Z",
        "reviewedById": null,
        "reviewedAt": null,
        "rejectionReason": null,
        "createdAt": "2026-12-03T09:00:00.000Z",
        "updatedAt": "2026-12-03T09:10:00.000Z"
      },
      {
        "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
        "operatorId": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
        "type": "IMT_LICENCE_CERTIFICATE",
        "fileUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
        "version": 1,
        "isCurrent": true,
        "status": "SUBMITTED",
        "issuedAt": null,
        "expiresAt": null,
        "uploadedById": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "submittedAt": "2026-12-03T09:10:00.000Z",
        "reviewedById": null,
        "reviewedAt": null,
        "rejectionReason": null,
        "createdAt": "2026-12-03T09:00:00.000Z",
        "updatedAt": "2026-12-03T09:10:00.000Z"
      }
    ]
  }
}
```

> **Note (verified):** `data` is the `TvdeOperator` row **plus `documents`**: the current version of every document type uploaded so far, one object per type (`type`, `fileUrl`, `version`, `isCurrent`, `status: "SUBMITTED"`, ...). `photoUrl` is a column of the row itself, not a document. The example shows two of the six documents the sample request creates (`IMT_LICENCE_CERTIFICATE`, `COMPANY_REGISTRATION_CERTIFICATE`, `PROOF_OF_REGISTERED_ADDRESS`, `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `IBAN_PROOF`); a re-upload of a type creates version 2 and supersedes version 1.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | No document sent, or a URL that is not from the upload API. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 6. Submit for review

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/operator/onboarding/submit` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 6. Submit for review |

Signs and submits the application for Admin review. All steps must be complete (check *1. Onboarding status*). `signatureUrl` is an uploaded image. After submission an Admin approves it in the Admin panel (*KYC review*).

**What must be on file before you can submit.** The server checks the saved record, not the request body. If anything is missing the answer is `400 BAD_REQUEST` and the `message` lists every missing field (documents are named by their body field, for example `ibanProofUrl`).

| Saved in | Required |
|---|---|
| Step 2, business details | `tradingName`, `imtLicenceNumber`, `nif` |
| Step 3, business location | `latitude`, `longitude`, `street`, `postalCode`, `country` |
| Step 4, bank details | `accountHolderName`, `iban` |
| Step 5, documents | `photoUrl`, and the six documents `imtLicenceCertificateUrl` (IMT licence certificate), `representativeIdFrontUrl` (representative ID front), `representativeIdBackUrl` (representative ID back), `proofOfRegisteredAddressUrl` (proof of registered address), `companyRegistrationCertificateUrl` (company registration certificate), `ibanProofUrl` (IBAN proof) |
| This request | `signerType`, `signatureUrl`, `termsAccepted: true`, `privacyAccepted: true` (and `representativeName` when `signerType` is `AUTHORIZED_REPRESENTATIVE`) |

The rows for steps 2 to 5 are the same checks that set `completedSteps.business`, `location`, `bank` and `documents` in *1. Onboarding status* (`documents` is `true` only when `photoUrl` and all six documents are present). Other fields, such as `legalCompanyName`, the contact details, `city` and `district`, are optional.

**Request body**

```json
{
  "signerType": "MYSELF",
  "signatureUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "termsAccepted": true,
  "privacyAccepted": true
}
```

- `signerType`: `MYSELF` | `AUTHORIZED_REPRESENTATIVE` (then `representativeName` is required; `representativeIdNumber` optional).
- `termsAccepted` and `privacyAccepted` must be literally `true`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding submitted for review",
  "data": {
    "id": "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "tradingName": "Lisboa Rides Lda",
    "legalCompanyName": "Lisboa Rides, Lda.",
    "companyRegistrationNum": null,
    "nif": "123456789",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": null,
    "licenceExpiresAt": null,
    "contactEmail": "contact@lisboarides.example",
    "contactPhone": "+351211234567",
    "photoUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
    "latitude": 38.7223,
    "longitude": -9.1393,
    "street": "Rua Augusta 100",
    "city": "Lisboa",
    "district": "Lisboa",
    "state": "Lisboa",
    "postalCode": "1100-053",
    "country": "Portugal",
    "accountHolderName": "Lisboa Rides Lda",
    "iban": "PT50000201231234567890154",
    "signerType": "MYSELF",
    "representativeName": null,
    "representativeEmail": null,
    "representativePhone": null,
    "representativeRole": null,
    "representativeIdNumber": null,
    "signatureUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
    "termsAcceptedAt": "2026-12-03T09:10:00.000Z",
    "privacyAcceptedAt": "2026-12-03T09:10:00.000Z",
    "status": "SUBMITTED",
    "previousStatus": null,
    "rejectionReason": null,
    "suspensionReason": null,
    "adminNote": null,
    "submittedAt": "2026-12-03T09:10:00.000Z",
    "reviewedAt": null,
    "lastVerifiedAt": null,
    "nextReverificationAt": null,
    "reviewedById": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:10:00.000Z"
  }
}
```

> **Note (verified):** `data` is the **flat** `TvdeOperator` row **without** `documents`. `status` becomes `SUBMITTED` (not `UNDER_REVIEW`; an Admin moves it on), `submittedAt`, `termsAcceptedAt` and `privacyAcceptedAt` are set, and the application can no longer be edited until an Admin rejects it.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The application is incomplete (a step is missing). |
| 403 | `FORBIDDEN` | Already submitted / not editable. |
| 422 | `VALIDATION_ERROR` | Terms not accepted, or representative name missing. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that an Operator can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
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
| Operator - Sign up (step 1: send code) | `POST` | `/api/v1/auth/operator/signup` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#operator---sign-up-step-1-send-code) |
| Operator - Resend sign-up code | `POST` | `/api/v1/auth/operator/resend-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#operator---resend-sign-up-code) |
| Login - Driver / Operator / Fleet Manager / Admin | `POST` | `/api/v1/auth/login` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#login---driver--operator--fleet-manager--admin) |
| Forgot password - request reset code | `POST` | `/api/v1/auth/forgot-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#forgot-password---request-reset-code) |
| Reset password - set a new password with the code | `POST` | `/api/v1/auth/reset-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#reset-password---set-a-new-password-with-the-code) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflow: the onboarding wizard

1. `GET /operator/onboarding/status` -> `data.completedSteps` (`business`, `location`, `bank`, `documents`, `submitted`). Open the wizard at the first incomplete step.
2. `PATCH /operator/onboarding/business`, `/location`, `/bank`: each saves one step and can be repeated.
3. Documents: upload each file (`POST /upload`, folder `fleet-documents`), then `PATCH /operator/onboarding/documents` with the URLs (any subset per call; at least one).
4. `POST /operator/onboarding/submit` with the signature image URL and the two acceptances. The application leaves the editable state.
5. Show the status from `data.operator.status`: `DRAFT` (editable) -> `SUBMITTED` -> `UNDER_REVIEW` -> `APPROVED`; or `REJECTED` (editable again), `SUSPENDED`, `DEACTIVATED`.

An Admin approves or rejects the application (Admin panel > *Approve / Reject a Driver / Operator*).

## E. Permission restrictions

- **Operator ownership:** every onboarding route works on **the signed-in Operator's own record** - there is no Operator id in any URL or body, so one Operator can never read or edit another's data.
- The application is editable only while its status is `DRAFT` or `REJECTED` (otherwise `403`).
- Operator onboarding routes are `TVDE_OPERATOR`-only: a Fleet Manager, Driver or Admin gets `403`.
- Vehicles can be attached to an Operator only when it is `APPROVED`.
- NIF and IMT licence number must be unique across Operators (`409`).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: operator` on login / forgot / reset.
- **Validation:** `iban` is normalised (spaces removed, upper-cased) and format-checked; latitude/longitude ranges; `termsAccepted` and `privacyAccepted` must be exactly `true`; `representativeName` required when `signerType` is `AUTHORIZED_REPRESENTATIVE`.
- **Files:** URLs only, from our storage; JPEG/PNG/WEBP/PDF up to 10 MB.
- **Deprecated:** the old `/fleet/onboarding/*` routes forward to these with renamed fields and a `Deprecation` header. Do not use them in new code.
- **Common mistakes:** expecting a business dashboard API (none yet); submitting before every step is complete; assuming a Fleet Manager can use these routes; sharing a browser profile between an Operator and a Fleet Manager session (same cookie).
