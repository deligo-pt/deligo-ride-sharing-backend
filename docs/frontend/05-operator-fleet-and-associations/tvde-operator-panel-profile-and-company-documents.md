# TVDE Operator Panel: Profile and Company Documents

For the Operator panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The company profile is the `TvdeOperator` record. It is created at sign-up verification with
`status: "DRAFT"`. There is no separate `PATCH /operator/profile` route.

## 1. Read the company record

### `GET /api/v1/operator/onboarding/status`

Requires a `TVDE_OPERATOR` token. Fleet Managers cannot use it.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding status retrieved successfully",
  "data": {
    "operator": {
      "id": "o9b8...",
      "userId": "u4...",
      "tradingName": "Deligo Urban",
      "legalCompanyName": "Deligo Urban Lda",
      "companyRegistrationNum": null,
      "imtLicenceNumber": "IMT-12345",
      "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
      "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
      "nif": "123456789",
      "contactEmail": "ops@deligo.test",
      "contactPhone": "+351912345678",
      "photoUrl": "https://files.example.com/fleet-documents/operator.jpg",
      "latitude": 38.7223,
      "longitude": -9.1393,
      "street": "Rua Augusta 1",
      "city": "Lisboa",
      "district": "Lisboa",
      "state": null,
      "postalCode": "1100-053",
      "country": "PT",
      "accountHolderName": "Deligo Urban Lda",
      "iban": "PT50123456789012345678901",
      "signerType": "AUTHORIZED_REPRESENTATIVE",
      "representativeName": "Maria Costa",
      "representativeIdNumber": "12345678",
      "signatureUrl": "operator-documents/o9b8.../SIGNATURE/7a2e....png",
      "termsAcceptedAt": "2026-12-10T09:00:00.000Z",
      "privacyAcceptedAt": "2026-12-10T09:00:00.000Z",
      "status": "APPROVED",
      "previousStatus": null,
      "rejectionReason": null,
      "suspensionReason": null,
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "reviewedAt": "2026-12-10T10:00:00.000Z",
      "documents": [
        {
          "id": "d1...",
          "operatorId": "o9b8...",
          "type": "IMT_LICENCE_CERTIFICATE",
          "fileUrl": "operator-documents/o9b8.../IMT_LICENCE_CERTIFICATE/6f1c....pdf",
          "version": 1,
          "isCurrent": true,
          "status": "VERIFIED",
          "expiresAt": null,
          "reviewedAt": "2026-12-10T10:00:00.000Z",
          "rejectionReason": null
        }
      ]
    },
    "completedSteps": {
      "business": true,
      "location": true,
      "bank": true,
      "documents": true,
      "submitted": true
    }
  }
}
```

`documents` contains only current document versions (`isCurrent: true`), ordered by type. Use
`status`, `expiresAt` and `rejectionReason` from each document. The sample above shows one entry; the
real array contains every current document on file.

`completedSteps` is derived from the data:

| Step | True when |
|---|---|
| `business` | tradingName, imtLicenceNumber and nif are present |
| `location` | latitude, longitude, street, postalCode and country are present |
| `bank` | accountHolderName and iban are present |
| `documents` | photoUrl and all six required document URLs are on file |
| `submitted` | submittedAt is set and status is `SUBMITTED`, `UNDER_REVIEW` or `APPROVED` |

## 2. Editable states

| `operator.status` | Company profile | Company documents |
|---|---|---|
| `DRAFT` | Editable | Editable |
| `REJECTED` | Editable | Editable |
| `SUBMITTED` | Locked | Locked |
| `UNDER_REVIEW` | Locked | Locked |
| `APPROVED` | Locked | Locked |
| `SUSPENDED` | Locked | Locked |
| `DEACTIVATED` | Locked | Locked |

Saving or submitting while locked returns `403 FORBIDDEN`:
`Onboarding profile cannot be modified in its current status`.

After approval there is **no** route to change the company profile or replace company documents. Only
an `APPROVED` Operator can still request a licence renewal through `PATCH /operator/licence`
(an Admin approves it).

## 3. Business details

### `PATCH /api/v1/operator/onboarding/business`

```json
{
  "tradingName": "Deligo Urban",
  "legalCompanyName": "Deligo Urban Lda",
  "imtLicenceNumber": "IMT-12345",
  "nif": "123456789",
  "contactEmail": "ops@deligo.test",
  "contactPhone": "+351912345678"
}
```

| Field | Rule |
|---|---|
| `tradingName` | Required |
| `imtLicenceNumber` | Required, unique |
| `nif` | Required, unique; format not checked |
| `legalCompanyName` | Optional |
| `contactEmail` | Optional email or empty string |
| `contactPhone` | Optional |

The save replaces the step: an optional field left out is cleared. `409 CONFLICT` for a duplicate
licence number or NIF. The licence dates are not accepted here.

## 4. Location and bank

### `PATCH /api/v1/operator/onboarding/location`

```json
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "street": "Rua Augusta 1",
  "city": "Lisboa",
  "district": "Lisboa",
  "state": null,
  "postalCode": "1100-053",
  "country": "PT"
}
```

Required: latitude, longitude, street, postalCode, country. Optional: city, district, state. The save
replaces the step.

### `PATCH /api/v1/operator/onboarding/bank`

```json
{
  "accountHolderName": "Deligo Urban Lda",
  "iban": "PT50 1234 5678 9012 3456 7890 1"
}
```

Required: accountHolderName, a valid IBAN. Spaces are removed and letters upper-cased.

## 5. Company documents

Company documents and the signature go to **private** storage. Only the Operator photo is a public
file.

| File | Upload with | Send back |
|---|---|---|
| Operator photo | `POST /api/v1/upload`, `folder=fleet-documents` | the returned URL, as `photoUrl` |
| Company documents and signature | `POST /api/v1/operator/documents/uploads` | the returned `storageKey` |

### `POST /api/v1/operator/documents/uploads`

`multipart/form-data` with two fields and a `TVDE_OPERATOR` Bearer token:

| Field | Rule |
|---|---|
| `documentType` | `IMT_LICENCE_CERTIFICATE`, `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `PROOF_OF_REGISTERED_ADDRESS`, `COMPANY_REGISTRATION_CERTIFICATE`, `IBAN_PROOF` or `SIGNATURE` |
| `file` | JPEG, PNG, WEBP or PDF, at most 10 MB. The content must match the type |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document file uploaded successfully",
  "data": {
    "storageKey": "operator-documents/<operatorId>/IBAN_PROOF/<uuid>.pdf",
    "mimeType": "application/pdf",
    "sizeBytes": 48213,
    "documentType": "IBAN_PROOF"
  }
}
```

The upload only stores the file. It is attached when you send the key in the next call. The route is
limited to 30 requests a minute.

### Opening your own document

`GET /api/v1/operator/documents/:documentId/download-url` returns `{ "url": "...", "expiresAt": "..." }`.
The link is short-lived: ask for it when the user clicks, and do not store it. A document saved before
private storage still holds a public URL in `fileUrl` and this route answers `409 LEGACY_FILE`.
There is no route for the Operator to download their own signature.

| Status | `code` | Cause |
|---|---|---|
| `400` | `PRIVATE_FILE_REQUIRED` | A URL, or a key that is not from your own upload |
| `400` | `PRIVATE_FILE_NOT_FOUND` | The key points to no stored file. Upload again |
| `400` | `INVALID_FILE_CONTENT` | The file content does not match its type |
| `422` | `VALIDATION_ERROR` | An old `...Url` document field, `signatureUrl` or `documentUrl` was sent |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Storage is down. Try again later |

### `PATCH /api/v1/operator/onboarding/documents`

| Field | Expiry field | `TvdeOperatorDocument.type` |
|---|---|---|
| `photoUrl` (public URL) | none | stored on the Operator row |
| `imtLicenceCertificateKey` | none; Admin records the IMT expiry | `IMT_LICENCE_CERTIFICATE` |
| `representativeIdFrontKey` | `representativeIdFrontExpiresAt` | `REPRESENTATIVE_ID_FRONT` |
| `representativeIdBackKey` | `representativeIdBackExpiresAt` | `REPRESENTATIVE_ID_BACK` |
| `proofOfRegisteredAddressKey` | `proofOfRegisteredAddressExpiresAt` | `PROOF_OF_REGISTERED_ADDRESS` |
| `companyRegistrationCertificateKey` | `companyRegistrationCertificateExpiresAt` | `COMPANY_REGISTRATION_CERTIFICATE` |
| `ibanProofKey` | `ibanProofExpiresAt` | `IBAN_PROOF` |

Send any subset, at least one field.

```json
{
  "photoUrl": "https://files.example.com/fleet-documents/operator.jpg",
  "imtLicenceCertificateKey": "operator-documents/<operatorId>/IMT_LICENCE_CERTIFICATE/<uuid>.pdf",
  "representativeIdFrontKey": "operator-documents/<operatorId>/REPRESENTATIVE_ID_FRONT/<uuid>.jpg",
  "representativeIdFrontExpiresAt": "2030-12-31T00:00:00Z",
  "representativeIdBackKey": "operator-documents/<operatorId>/REPRESENTATIVE_ID_BACK/<uuid>.jpg",
  "representativeIdBackExpiresAt": "2030-12-31T00:00:00Z",
  "proofOfRegisteredAddressKey": "operator-documents/<operatorId>/PROOF_OF_REGISTERED_ADDRESS/<uuid>.pdf",
  "companyRegistrationCertificateKey": "operator-documents/<operatorId>/COMPANY_REGISTRATION_CERTIFICATE/<uuid>.pdf",
  "ibanProofKey": "operator-documents/<operatorId>/IBAN_PROOF/<uuid>.pdf"
}
```

Rules:

- A new file creates a new version. Send its expiry again or it is empty.
- An expiry alone updates the existing document; `400` if none exists.
- `imtLicenceCertificateExpiresAt` is rejected (`422`); the Admin records it.
- `data` is the Operator with current `documents[]`; `fileUrl` there holds the storage key.
- Required for submission: `photoUrl` and all six documents.

## 6. Submit

### `POST /api/v1/operator/onboarding/submit`

```json
{
  "signerType": "AUTHORIZED_REPRESENTATIVE",
  "representativeName": "Maria Costa",
  "representativeIdNumber": "12345678",
  "signatureKey": "operator-documents/<operatorId>/SIGNATURE/<uuid>.png",
  "termsAccepted": true,
  "privacyAccepted": true
}
```

- `signerType`: `MYSELF` or `AUTHORIZED_REPRESENTATIVE`.
- `representativeName` required for the representative type.
- `representativeIdNumber` optional.
- `signatureKey` required: upload with `documentType=SIGNATURE` (section 5).
- Both acceptances must be exactly `true`.
- Required beforehand: tradingName, imtLicenceNumber, nif, latitude, longitude, street, postalCode,
  country, accountHolderName, iban, photoUrl and all six documents.
- `licenceExpiresAt` is not required to submit, but if present it must be future and after issue.

`200` returns the Operator with `status: "SUBMITTED"`. Missing fields are `400 BAD_REQUEST` with the
field names in `message`.

## 7. Review result

| Result | What the panel sees |
|---|---|
| Approved | Operator `APPROVED`, account `ACTIVE`, current non-expired documents `VERIFIED` |
| Rejected | Operator `REJECTED`, `rejectionReason`, current submitted documents `REJECTED`; editable again |
| Blocked | All sessions end; sign-in `403` |

The Admin review is documented in
[admin-and-super-admin-reviewing-registrations.md](../02-registration-and-approval/admin-and-super-admin-reviewing-registrations.md#7-reviewing-a-tvde-operator).

## 8. Errors

| Status | `code` / message | Cause | UI |
|---|---|---|---|
| `403` | `Onboarding profile cannot be modified...` | Status locked | Read-only |
| `409` | `CONFLICT` | Duplicate licence/NIF | Correct value |
| `400` | `BAD_REQUEST` | Missing submit fields, expiry without document | Show missing fields |
| `422` | `VALIDATION_ERROR` | Bad/unknown/date field | Map fields |
| `404` | `NOT_FOUND` | No Operator profile | Restart/support |
| `401` | `UNAUTHORIZED` | Token expired | Refresh/sign in |
