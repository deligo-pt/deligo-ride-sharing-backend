# Operator Onboarding

## Navigation

- Module Purpose
- Panels That Use This Module
- Application Status
- Onboarding Steps
- The Operator record
- API Index and API Reference
- Legacy Routes
- Related Modules and Frontend Implementation Notes

Related Documentation: Driver and KYC, File Upload, Fleet Management, Vehicle Management, Notifications, Common Workflows.

## Module Purpose

Operator Onboarding is how a TVDE Operator (a licensed company) sets up its profile and applies for approval: business details, address, bank details, documents, and a signed submission. An Admin then reviews the application.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| TVDE Operator Panel | Fill in the six onboarding steps, follow the status, fix and resubmit after a rejection. |
| Admin Panel | Review the application in the shared review queue (Driver and KYC): approve, reject, block, unblock. |
| Super Admin Panel | Same as the Admin Panel. |
| Fleet Manager Panel | No access: every onboarding route answers `403` for this role. |

## Application Status

| Status | Meaning | Operator can edit steps |
|---|---|---|
| `DRAFT` | Created at sign-up. Not submitted yet. | Yes |
| `SUBMITTED` | Sent for review. | No |
| `UNDER_REVIEW` | An Admin is reviewing it. | No |
| `APPROVED` | Approved. Vehicles and Drivers can be linked to this Operator. | No |
| `REJECTED` | Rejected with a reason. The Operator can fix and resubmit. | Yes |
| `SUSPENDED` | Blocked by an Admin. The account cannot sign in. | No |
| `DEACTIVATED` | Closed. | No |

| From | To | Triggered by |
|---|---|---|
| `DRAFT` or `REJECTED` | `SUBMITTED` | *6. Submit for review* |
| `SUBMITTED` or `UNDER_REVIEW` | `APPROVED` | Admin: *Approve a Driver / Operator* |
| `SUBMITTED` or `UNDER_REVIEW` | `REJECTED` | Admin: *Reject a Driver / Operator* |
| any | `SUSPENDED` | Admin: *Block a Driver / Operator* |
| `SUSPENDED` | the previous status | Admin: *Unblock a Driver / Operator* |

## Onboarding Steps

| Step | API | Done when |
|---|---|---|
| Business | *2. Save business details* | Trading name, IMT licence number and NIF are saved. |
| Location | *3. Save business location* | Coordinates, street, postal code and country are saved. |
| Bank | *4. Save bank details* | Account holder and IBAN are saved. |
| Documents | *5. Save documents* | The photo and the six required documents are saved. |
| Submit | *6. Submit for review* | The application is signed and sent. |

The steps can be saved in any order. Submitting needs all of them.

## The Operator record

Every onboarding response is built from the `TvdeOperator` row (and, in steps 1 and 5, its documents). Nothing is hidden from the owner: internal review fields such as `adminNote`, `suspensionReason` and `reviewedById` are returned too (normally `null` for the owner) - do not show them in the UI.

| Field | Type | Meaning |
|---|---|---|
| `id`, `userId` | uuid | The Operator record and its owner account. |
| `tradingName`, `legalCompanyName`, `companyRegistrationNum` | string or null | Business names and registration number. |
| `nif`, `imtLicenceNumber` | string or null | Tax number and IMT licence number (each unique among Operators). |
| `licenceIssuedAt`, `licenceExpiresAt` | ISO date or null | Licence validity. **Not set by the onboarding calls**: an Operator cannot send or change either field (a value in an onboarding request body is ignored). Only an Admin sets `licenceExpiresAt`, with *Set an Operator's licence expiry* (Driver and KYC). `licenceExpiresAt` stays `null` until then. |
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
| `documents[]` (steps 1 and 5 only) | array | `id`, `operatorId`, `type` (`COMPANY_REGISTRATION_CERTIFICATE`, `NIF_CERTIFICATE`, `IMT_LICENCE_CERTIFICATE`, `PROOF_OF_REGISTERED_ADDRESS`, `REPRESENTATIVE_AUTHORITY`, `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `IBAN_PROOF`, `OPERATOR_LIABILITY_INSURANCE`, `OTHER`), `fileUrl`, `version`, `isCurrent`, `status` (`SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`), `issuedAt`, `expiresAt`, `uploadedById`, `submittedAt`, `reviewedById`, `reviewedAt`, `rejectionReason`, `createdAt`, `updatedAt`. `expiresAt` is the expiry the Operator entered for that version of the document (see *Document expiry dates* in step 5). For `IMT_LICENCE_CERTIFICATE` the onboarding API never writes it, so new IMT versions have `null`; older migrated IMT rows may still hold a copied value, which the system does not use (see *Who sets the licence expiry*). `issuedAt` is never set by the API. |

### Who sets the licence expiry

The Operator uploads the IMT licence certificate in step 5, but never enters its expiry date. After the application is submitted, an Admin reads the date from the certificate and records it with `PATCH /api/v1/kyc/operators/:id/licence-expiry` (see *Set an Operator's licence expiry* in Driver and KYC). Notes for the Operator Panel:

- `TvdeOperator.licenceExpiresAt` is the only licence expiry the system uses (it is what the dispatch eligibility check reads). `TvdeOperatorDocument.expiresAt` is not used for this licence: new IMT certificate versions created through the onboarding flow never write it. Historical rows migrated from the old data may contain a copied expiry value on an `IMT_LICENCE_CERTIFICATE` document row. Ignore it: it is not authoritative, and any future expiry reminder job must explicitly exclude `IMT_LICENCE_CERTIFICATE` document rows and read only `licenceExpiresAt`. (Only the other documents have an expiry the Operator can enter: see *Document expiry dates* in step 5.)
- Submitting and approval do not need an expiry date. The Operator sees `licenceExpiresAt` in its own responses once an Admin has entered it, and `null` before that.
- Do not show an IMT expiry input in the onboarding form. A `licenceExpiresAt` or `licenceIssuedAt` value sent in an onboarding request is dropped and the request still succeeds. `imtLicenceCertificateExpiresAt` on the documents request is refused with `422`.
- An expired date blocks dispatch for the Operator's Drivers, so the licence must be kept current. **There is no renewal upload path yet.** Only an Operator in `DRAFT` or `REJECTED` can update onboarding documents or their expiry dates through the onboarding API; an `APPROVED` Operator cannot upload a renewed certificate or change a document expiry (`403`). Renewing after approval needs a separate workflow that does not exist yet, so do not offer a "renew" action to an approved Operator in the UI.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| 1. Onboarding status | GET | `/api/v1/operator/onboarding/status` | TVDE Operator Panel |
| 2. Save business details | PATCH | `/api/v1/operator/onboarding/business` | TVDE Operator Panel |
| 3. Save business location | PATCH | `/api/v1/operator/onboarding/location` | TVDE Operator Panel |
| 4. Save bank details | PATCH | `/api/v1/operator/onboarding/bank` | TVDE Operator Panel |
| 5. Save documents | PATCH | `/api/v1/operator/onboarding/documents` | TVDE Operator Panel |
| 6. Submit for review | POST | `/api/v1/operator/onboarding/submit` | TVDE Operator Panel |

## API Reference

### 1. Onboarding status

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/operator/onboarding/status` |
| **Purpose** | Shows the Operator's saved data and which onboarding steps are complete, so the panel can show a progress screen. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 1. Onboarding status |

Returns the Operator record and which onboarding steps are complete. Sign in with the **operator** portal first. Call it between steps to see progress.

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

> **Note (verified against the code):** `data.operator` is the whole `TvdeOperator` row (every column of the record table) plus `documents` (the **current** version of each uploaded document type; an empty array until step 5). `data.completedSteps` has five booleans. Columns not filled yet are `null`. The example is taken after step 2, so `business` is `true` and the rest are `false`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Operator profile not found. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- `completedSteps` is computed on every call from the saved data, not stored:
  - `business`: `tradingName`, `imtLicenceNumber` and `nif` are set.
  - `location`: `latitude`, `longitude`, `street`, `postalCode` and `country` are set.
  - `bank`: `accountHolderName` and `iban` are set.
  - `documents`: `photoUrl` is set **and** all six required documents (see *5. Save documents*) have a current version.
  - `submitted`: `submittedAt` is set and the status is `SUBMITTED`, `UNDER_REVIEW` or `APPROVED`.
- `404` when the account has no Operator record. The record is created with status `DRAFT` when the account is created.
- `documents[]` lists only current versions (`isCurrent: true`).

**Frontend integration notes (recommendations)**

- Use `operator.status` to choose the screen: editable steps for `DRAFT` and `REJECTED`, a read-only "under review" screen for `SUBMITTED` and `UNDER_REVIEW`, the dashboard for `APPROVED`.
- Show `operator.rejectionReason` when the status is `REJECTED`.
- Do not show the internal review fields (`adminNote`, `suspensionReason`, `reviewedById`).

Related Documentation: API Error Handling.

### 2. Save business details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/business` |
| **Purpose** | Saves the company name, IMT licence number, tax number and contacts (step 1 of the form). |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 2. Save business details |

Saves the trading name, IMT licence number and NIF (the IMT licence number and the NIF must each be unique among Operators). Allowed only while the application is editable (status `DRAFT` or `REJECTED`), otherwise `403`.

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

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `tradingName` | string | Yes | Trimmed, at least 1 character. |
| `legalCompanyName` | string | No | Trimmed. |
| `imtLicenceNumber` | string | Yes | Trimmed, at least 1 character. Unique among Operators. |
| `nif` | string | Yes | Trimmed, at least 1 character. Unique among Operators. The backend does not check the NIF format or check digit. |
| `contactEmail` | string | No | A valid e-mail address, or an empty string. |
| `contactPhone` | string | No | Trimmed. Not checked as a phone number. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 409 | `CONFLICT` | An operator with this NIF / licence number already exists. |
| 422 | `VALIDATION_ERROR` | Missing required field. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise).
- The call replaces the whole step: an optional field that is left out, or sent empty, is saved as empty (`null`). Send all values every time.
- A duplicate `imtLicenceNumber` or `nif` answers `409 CONFLICT`.

**Frontend integration notes (recommendations)**

- Pre-fill the form from *1. Onboarding status* and send the full form on save.
- Show the `409` as a field error on the IMT licence number or the NIF.

Related Documentation: API Error Handling.

### 3. Save business location

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/location` |
| **Purpose** | Saves the registered business address and map position. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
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

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `latitude` | number | Yes | Between -90 and 90. |
| `longitude` | number | Yes | Between -180 and 180. |
| `street` | string | Yes | Trimmed, at least 1 character. |
| `city` | string | No | Trimmed. |
| `district` | string | No | Trimmed. |
| `state` | string | No | Trimmed. |
| `postalCode` | string | Yes | Trimmed, at least 1 character. No format check. |
| `country` | string | Yes | Trimmed, at least 1 character. Free text, not checked against a country list. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Coordinates out of range or missing address fields. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise).
- The call replaces the whole step: optional fields that are left out are saved as empty (`null`).

**Frontend integration notes (recommendations)**

- Use the same address search and map picker as other panels and send the chosen coordinates.

Related Documentation: API Error Handling.

### 4. Save bank details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/bank` |
| **Purpose** | Saves the account holder and IBAN used for payouts. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 4. Save bank details |

Saves the payout account. The IBAN is normalised (spaces removed, upper-cased) and format-checked.

**Request body**

```json
{
  "accountHolderName": "Lisboa Rides Lda",
  "iban": "PT50 0002 0123 1234 5678 9015 4"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `accountHolderName` | string | Yes | Trimmed, at least 1 character. |
| `iban` | string | Yes | Spaces are removed and letters are upper-cased by the backend. Must match two letters, two digits, then 11 to 30 letters or digits. The check digits are not verified. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Invalid IBAN format. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise).
- The response contains the normalised IBAN (no spaces, upper case).

**Frontend integration notes (recommendations)**

- Let the user type spaces; the backend removes them. Show the returned value after saving.
- Treat the IBAN as sensitive data: do not log it.

Related Documentation: API Error Handling.

### 5. Save documents

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/documents` |
| **Purpose** | Saves the Operator's photo and the six required documents, as URLs from the upload API. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 5. Save documents |

Attaches uploaded documents, and optionally the expiry date of five of them. Every file value must be a URL returned by the upload API (upload first). Upload with `uploadFolder=fleet-documents` as a convention: the server only checks that the URL is from our storage and does **not** check the folder, so a URL from another folder is also accepted here. At least one field is required; you may send them over several calls. For a quick test the same `uploadedFileUrl` is used for each.

**Request body**

```json
{
  "photoUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "imtLicenceCertificateUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "representativeIdFrontUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "representativeIdBackUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "proofOfRegisteredAddressUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "companyRegistrationCertificateUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "ibanProofUrl": "https://storage.example.com/deligo/fleet-documents/1733000000000-document.jpg",
  "representativeIdFrontExpiresAt": "2031-05-20T00:00:00Z",
  "representativeIdBackExpiresAt": "2031-05-20T00:00:00Z",
  "proofOfRegisteredAddressExpiresAt": "2027-03-01T00:00:00Z",
  "companyRegistrationCertificateExpiresAt": "2027-06-30T00:00:00Z",
  "ibanProofExpiresAt": "2030-01-31T00:00:00Z"
}
```

- Every field is optional individually, but at least one file URL or expiry date must be present. The expiry fields are optional; the sample sends them all only to show their format.

**Documents and versions**

- Each document field is one document type. Sending a URL for a type that already has a document stores it as a **new version** (`version` 2, 3, ...) and marks the previous one `SUPERSEDED`. Only the current version (`isCurrent: true`) is returned in `documents[]` and counts for `completedSteps.documents` and the submission check. Sending the same URL again, with the same expiry or none, changes nothing. A different expiry also creates a new version: see *Document expiry dates*.
- A document's `status` is one of `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`. A new upload starts as `SUBMITTED`.
- When you submit again after a rejection, the current documents that were `REJECTED` or `RESUBMISSION_REQUIRED` go back to `SUBMITTED` together with the application.

**Request fields**

| Field | Stored as | Required to submit | Description and validation |
|---|---|---|---|
| `photoUrl` | `photoUrl` on the Operator (not a document) | Yes | File URL from the upload API. |
| `imtLicenceCertificateUrl` | `IMT_LICENCE_CERTIFICATE` | Yes | File URL from the upload API. |
| `companyRegistrationCertificateUrl` | `COMPANY_REGISTRATION_CERTIFICATE` | Yes | File URL from the upload API. |
| `proofOfRegisteredAddressUrl` | `PROOF_OF_REGISTERED_ADDRESS` | Yes | File URL from the upload API. |
| `representativeIdFrontUrl` | `REPRESENTATIVE_ID_FRONT` | Yes | File URL from the upload API. |
| `representativeIdBackUrl` | `REPRESENTATIVE_ID_BACK` | Yes | File URL from the upload API. |
| `ibanProofUrl` | `IBAN_PROOF` | Yes | File URL from the upload API. |
| `representativeIdFrontExpiresAt` | `expiresAt` of `REPRESENTATIVE_ID_FRONT` | No | ISO 8601 UTC datetime. |
| `representativeIdBackExpiresAt` | `expiresAt` of `REPRESENTATIVE_ID_BACK` | No | ISO 8601 UTC datetime. |
| `proofOfRegisteredAddressExpiresAt` | `expiresAt` of `PROOF_OF_REGISTERED_ADDRESS` | No | ISO 8601 UTC datetime. |
| `companyRegistrationCertificateExpiresAt` | `expiresAt` of `COMPANY_REGISTRATION_CERTIFICATE` | No | ISO 8601 UTC datetime. |
| `ibanProofExpiresAt` | `expiresAt` of `IBAN_PROOF` | No | ISO 8601 UTC datetime. |
| `imtLicenceCertificateExpiresAt` | none | Not accepted | Always `422`: the IMT licence expiry is entered by an Admin after reviewing the certificate (see *Who sets the licence expiry*). |

**Document expiry dates**

- Five documents can carry an optional expiry: `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `PROOF_OF_REGISTERED_ADDRESS`, `COMPANY_REGISTRATION_CERTIFICATE` and `IBAN_PROOF`. None of them requires one, and submitting does not need one.
- The format is an ISO 8601 UTC datetime with a `Z`, for example `2031-05-20T00:00:00Z`. Date-only values, offsets such as `+01:00`, local times without `Z`, impossible dates, `null`, an empty string and non-strings are rejected with `422`. A date in the past is accepted: it is stored as entered, and the Admin reviews the document. The ID front and back are separate documents, so send the expiry for each side.
- An expiry cannot be cleared. `null` is rejected; to change a date, send the new date, and to drop a wrong date, upload a new file.
- **Versioning.** The expiry belongs to a version of a document, so a change of date is a new version:

| Request | Result |
|---|---|
| New file URL, with an expiry | New version with that expiry. |
| New file URL, no expiry | New version with `expiresAt: null`. The previous file's expiry is **never** carried over to a new file. |
| Same file URL, different expiry | New version with the same file and the new expiry. |
| Same file URL, same expiry | Nothing changes. |
| Same file URL, no expiry sent | Nothing changes, and the existing expiry is kept. |
| Expiry only, no URL | Applies to the file already on record (new version if the date differs). With no current document of that type the request is `400`: upload the document first. |

  The dates are compared as exact instants, so `2030-01-15T00:00:00Z` and `2030-01-15T00:00:00.000Z` are the same. A request is applied as a whole: if one document in it fails, none of its changes are saved.
- The previous version is kept as history with status `SUPERSEDED`, and keeps its own `expiresAt`, review fields and rejection reason. Only the current version is returned. A new version always starts as `SUBMITTED` with no review data, so a document that was `VERIFIED` is reviewed again when its date changes.
- Only an Operator in `DRAFT` or `REJECTED` can send any of this, as before. After approval the Operator cannot change documents or dates through this API.
- The expiry the Operator enters is self-declared and not verified, and an Admin cannot edit it.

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 400 | `BAD_REQUEST` | An expiry was sent for a document type that has no current document yet (and no URL for it in the same request). |
| 422 | `VALIDATION_ERROR` | Nothing to save, a URL that is not from the upload API, an invalid or `null` expiry, or `imtLicenceCertificateExpiresAt`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- Every field is optional, but at least one file URL or expiry date must be sent (`422` otherwise). Each URL must point to the platform's file storage; the folder is not checked.
- Each expiry must be an ISO 8601 UTC datetime (see *Document expiry dates*). Other keys in the body are ignored, except `imtLicenceCertificateExpiresAt`, which is refused.

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise). The status is checked again under the account lock that Admin decisions use, so an update that is waiting while the Operator is submitted or blocked is refused (`403`) instead of being written over it.
- Each URL, and each changed expiry, becomes a new version of its document type. The previous current version is kept as history with status `SUPERSEDED`. Sending the URL that is already current changes nothing.
- The document types `NIF_CERTIFICATE`, `REPRESENTATIVE_AUTHORITY`, `OPERATOR_LIABILITY_INSURANCE` and `OTHER` exist in the data model but cannot be uploaded through this API.
- You can send the fields in several calls; the response always lists the current documents.

**Frontend integration notes (recommendations)**

- Upload each file first (see File Upload), then send the returned URL. Save after each upload, or once per screen.
- Show a document as "replaced" only when the URL changes. A changed date also creates a new version, so show it as "updated".
- Offer an expiry input only for the five supported documents, and not for the IMT licence certificate. Read the stored value from `expiresAt` of the document in `documents[]` (`GET .../onboarding/status` and this response). When the user replaces a file, ask for its expiry again: the old date is not kept for a new file.

Related Documentation: API Error Handling.

### 6. Submit for review

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/operator/onboarding/submit` |
| **Purpose** | Signs the application and sends it to the Admins for review. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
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

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `signerType` | enum | Yes | `MYSELF` or `AUTHORIZED_REPRESENTATIVE`. |
| `representativeName` | string | When `signerType` is `AUTHORIZED_REPRESENTATIVE` | Trimmed. Ignored (cleared) for `MYSELF`. |
| `representativeIdNumber` | string | No | Trimmed. Ignored (cleared) for `MYSELF`. |
| `signatureUrl` | URL | Yes | File URL from the upload API (signature image). |
| `termsAccepted` | boolean | Yes | Must be `true`. |
| `privacyAccepted` | boolean | Yes | Must be `true`. |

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The application is incomplete (a step is missing). |
| 403 | `FORBIDDEN` | Already submitted / not editable. |
| 422 | `VALIDATION_ERROR` | Terms not accepted, or representative name missing. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise).
- All earlier steps must be complete. Otherwise `400` with the message "Cannot submit onboarding. Missing required fields: ..." that lists every missing field name (for example `tradingName`, `iban`, `photoUrl`, `ibanProofUrl`).

**Side effects**

- Status becomes `SUBMITTED`; `submittedAt`, `termsAcceptedAt` and `privacyAcceptedAt` are set; a previous `rejectionReason` is cleared.
- Current documents that were `REJECTED` or `RESUBMISSION_REQUIRED` return to `SUBMITTED`.
- This call sends no notification. Admins see the application in *Pending reviews* (see Driver and KYC).

**Frontend integration notes (recommendations)**

- After success lock the form: further step calls answer `403` until an Admin rejects the application.
- Poll or re-open *1. Onboarding status* to follow the review. The result also arrives as a notification (see Notifications).

Related Documentation: API Error Handling.

## Legacy Routes

The old `/api/v1/fleet/onboarding/*` routes (status, business, location, bank, documents, submit) still work for an Operator (`TVDE_OPERATOR`). They run the same logic and validation, rename some fields, and answer with a `Deprecation: true` header and a `Link` header (`rel="successor-version"`) that points to the matching `/api/v1/operator/onboarding/*` route. New clients must use the `/operator/onboarding` routes.

| Legacy field | Current field |
|---|---|
| `businessName` | `tradingName` |
| `legalBusinessName` | `legalCompanyName` |
| `licenseNumber` | `imtLicenceNumber` |
| `nifNumber` | `nif` |
| `businessEmail` | `contactEmail` |
| `businessPhone` | `contactPhone` |
| `businessLicenseUrl` | `imtLicenceCertificateUrl` |
| `idProofFrontUrl` | `representativeIdFrontUrl` |
| `idProofBackUrl` | `representativeIdBackUrl` |
| `addressProofUrl` | `proofOfRegisteredAddressUrl` |
| `activityDocumentUrl` | `companyRegistrationCertificateUrl` |
| `representativeId` (submit) | `representativeIdNumber` |

On `PATCH /api/v1/fleet/onboarding/documents` the new expiry field names (for example `ibanProofExpiresAt`) are accepted as they are and are not renamed; the legacy response does not show them. The legacy responses use the old profile shape (a flat `profile` object with the old field names and the document URLs inline). The legacy `verificationStatus` is `PENDING_VERIFICATION` for `DRAFT` and `UNDER_REVIEW` for `SUBMITTED`; other values are unchanged.

## What Happens After Approval

- The Operator can be named by Driver associations and vehicle assignments. No API creates them today (see Fleet Management).
- A Driver's vehicle is created as "Operator managed" only when that Driver has an active association with an approved Operator (see Vehicle Management).

## Related Modules

- Driver and KYC: the Admin review queue and decisions.
- File Upload: photo, documents and signature files.
- Fleet Management: members, associations and assignments of an approved Operator.
- Vehicle Management: vehicles under an Operator.
- Notifications: the review result.

## Frontend Implementation Notes

- Build the onboarding as a stepper driven by `completedSteps` and `operator.status`.
- Save each step with all its fields: omitted optional fields are cleared.
- Surface the backend's list of missing fields from the `400` of the submit call.
- After a rejection show `rejectionReason`, re-open the steps, and let the Operator submit again.
