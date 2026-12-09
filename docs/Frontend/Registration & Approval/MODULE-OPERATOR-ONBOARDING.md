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

> **Integration note (2026-12 dev merge):** the business-details step saves the IMT licence
> **number** only. The IMT dates are recorded with `PATCH /operator/licence` (see *Licence dates*),
> which stays available during onboarding and after approval. Older samples below that include
> `licenceIssuedAt` / `licenceExpiresAt` in a business-details body are harmless but those fields are
> ignored.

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
| `licenceIssuedAt`, `licenceExpiresAt` | ISO date or null | IMT licence validity. Recorded through `PATCH /operator/licence` (not the business step); `licenceExpiresAt` is required before submission and can be renewed through *Licence dates (renewal)* after approval. |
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

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| 1. Onboarding status | GET | `/api/v1/operator/onboarding/status` | TVDE Operator Panel |
| 2. Save business details | PATCH | `/api/v1/operator/onboarding/business` | TVDE Operator Panel |
| 3. Save business location | PATCH | `/api/v1/operator/onboarding/location` | TVDE Operator Panel |
| 4. Save bank details | PATCH | `/api/v1/operator/onboarding/bank` | TVDE Operator Panel |
| 5. Save documents | PATCH | `/api/v1/operator/onboarding/documents` | TVDE Operator Panel |
| 6. Submit for review | POST | `/api/v1/operator/onboarding/submit` | TVDE Operator Panel |
| Licence dates (renewal) | PATCH | `/api/v1/operator/licence` | TVDE Operator Panel |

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
      "licenceIssuedAt": "2025-01-01T00:00:00Z",
      "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
  - `business`: `tradingName`, `imtLicenceNumber`, `nif` and a future `licenceExpiresAt` are set.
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

> **Integration note (dev + Part 6):** this route does **not** accept `licenceIssuedAt` /
> `licenceExpiresAt`; they are ignored even if sent. The IMT **number** is saved here, then the dates
> are recorded with `PATCH /operator/licence` (available during onboarding and after approval). A
> future `licenceExpiresAt` must exist before step 6 can succeed.

- Required: `tradingName`, `imtLicenceNumber`, `nif`.
- Optional at save: `legalCompanyName`, `contactEmail` (e-mail or empty string), `contactPhone`.
- Record/renew the IMT dates with `PATCH /operator/licence`; the expiry must be future before step 6
  can succeed.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `tradingName` | string | Yes | Trimmed, at least 1 character. |
| `legalCompanyName` | string | No | Trimmed. |
| `imtLicenceNumber` | string | Yes | Trimmed, at least 1 character. Unique among Operators. |
| `nif` | string | Yes | Trimmed, at least 1 character. Unique among Operators. The backend does not check the NIF format or check digit. |
| `contactEmail` | string | No | A valid e-mail address, or an empty string. |
| `contactPhone` | string | No | Trimmed. Not checked as a phone number. |

The IMT dates are **not** fields of this route. Send them to `PATCH /operator/licence` (see the
licence section below); a future `licenceExpiresAt` is still required before submission.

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
    "licenceIssuedAt": "2025-01-01T00:00:00Z",
    "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
- **Exception:** omitting `licenceIssuedAt` or `licenceExpiresAt` leaves the stored value unchanged. This lets older clients save the business step without wiping the licence dates.
- A duplicate `imtLicenceNumber` or `nif` answers `409 CONFLICT`.
- A past `licenceExpiresAt`, or an expiry before the issue date, answers `422 VALIDATION_ERROR`.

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
    "licenceIssuedAt": "2025-01-01T00:00:00Z",
    "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
    "licenceIssuedAt": "2025-01-01T00:00:00Z",
    "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
    "licenceIssuedAt": "2025-01-01T00:00:00Z",
    "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
| 422 | `VALIDATION_ERROR` | No document sent, or a URL that is not from the upload API. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- Every field is optional, but at least one must be sent (`422` otherwise). Each URL must point to the platform's file storage; the folder is not checked.

**Business rules (backend)**

- Allowed only while the status is `DRAFT` or `REJECTED` (`403` otherwise).
- Each URL becomes a new version of its document type. The previous current version is kept as history with status `SUPERSEDED`. Sending the URL that is already current changes nothing.
- The document types `NIF_CERTIFICATE`, `REPRESENTATIVE_AUTHORITY`, `OPERATOR_LIABILITY_INSURANCE` and `OTHER` exist in the data model but cannot be uploaded through this API.
- You can send the fields in several calls; the response always lists the current documents.

**Frontend integration notes (recommendations)**

- Upload each file first (see File Upload), then send the returned URL. Save after each upload, or once per screen.
- Show a document as "replaced" only when the URL changes.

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
| Step 2, business details | `tradingName`, `imtLicenceNumber`, `nif`, and a future `licenceExpiresAt` |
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
    "licenceIssuedAt": "2025-01-01T00:00:00Z",
    "licenceExpiresAt": "2027-12-31T00:00:00Z",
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
- All earlier steps must be complete. Otherwise `400` with the message "Cannot submit onboarding. Missing required fields: ..." that lists every missing field name (for example `tradingName`, `licenceExpiresAt`, `iban`, `photoUrl`, `ibanProofUrl`).
- The IMT licence expiry must still be in the future when the application is submitted, and after its issue date. Otherwise `400` with a clear message.
- This is the date later used by Driver-association activation; a missing or expired date blocks new associations until it is renewed through *Licence dates (renewal)*.

**Side effects**

- Status becomes `SUBMITTED`; `submittedAt`, `termsAcceptedAt` and `privacyAcceptedAt` are set; a previous `rejectionReason` is cleared.
- Current documents that were `REJECTED` or `RESUBMISSION_REQUIRED` return to `SUBMITTED`.
- This call sends no notification. Admins see the application in *Pending reviews* (see Driver and KYC).

**Frontend integration notes (recommendations)**

- After success lock the form: further step calls answer `403` until an Admin rejects the application.
- Poll or re-open *1. Onboarding status* to follow the review. The result also arrives as a notification (see Notifications).

Related Documentation: API Error Handling.

## Licence dates (renewal)

Records or renews the IMT licence validity dates. Unlike the onboarding steps, this route stays
available after approval, because the onboarding profile is locked in `SUBMITTED`/`UNDER_REVIEW`/
`APPROVED` and an Operator must always be able to renew its licence.

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/licence` |
| **Purpose** | Save the IMT licence issue/expiry dates or renew the expiry. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Bearer access token |
| **Required role** | `TVDE_OPERATOR` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 04 - TVDE Operator Panel › Licence dates (renewal) |

**Request body**

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z"
}
```

- `licenceExpiresAt` is required and must be in the future.
- `licenceIssuedAt` is optional; if omitted, the stored issue date is kept. It cannot be in the
  future, and the expiry must be after it.
- The Operator must already have an `imtLicenceNumber`.

**Success response** - `200`

`data` is the flat `TvdeOperator` row (same shape as *2. Save business details*), with the new
`licenceIssuedAt` / `licenceExpiresAt` values.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | No IMT licence number on file, or expiry is not after the issue date. |
| 422 | `VALIDATION_ERROR` | Missing `licenceExpiresAt`, past expiry, future issue date, or invalid ISO date. |
| 404 | `NOT_FOUND` | The account has no Operator profile. |
| 403 | `FORBIDDEN` | The signed-in role is not `TVDE_OPERATOR`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Why it matters for associations:** an association can only become `ACTIVE` while the Operator is
`APPROVED` and has an IMT licence number with a **future** expiry date. If the date is missing or
expires, new Driver associations cannot be activated and existing ones stop being dispatchable
(`OPERATOR_LICENCE_EXPIRED` / `OPERATOR_LICENCE_EXPIRY_MISSING`). Renew the date here; the change is
picked up by the next eligibility check.

**Frontend integration notes**

- Show a renewal warning in the Operator dashboard well before `licenceExpiresAt`.
- Do not treat this route as an onboarding step; it is available in every Operator status.
- After renewal, association lists show `operatorOperational: true` again and eligibility no longer
  reports the licence reasons (other blockers may remain).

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

The legacy responses use the old profile shape (a flat `profile` object with the old field names and the document URLs inline). The legacy `verificationStatus` is `PENDING_VERIFICATION` for `DRAFT` and `UNDER_REVIEW` for `SUBMITTED`; other values are unchanged.

## What Happens After Approval

- The Operator can be named by Driver associations and vehicle assignments. Driver associations are created through the Part 6 API (Operator/Fleet Manager invite → Driver accepts → Operator confirms); vehicle assignment APIs are still missing.
- A Driver's vehicle is created as "Operator managed" only when that Driver has a live association with an approved Operator (see Vehicle Management).
- The IMT licence dates captured here are what association activation validates. They can be renewed after approval with `PATCH /operator/licence`.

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
