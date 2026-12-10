# Legacy KYC Documents and Reconciliation

This page documents the older URL-based KYC flow that still exists beside the versioned private
document system. Do not build new screens on these routes unless you are maintaining an older screen.

## 1. Public requirements

### `GET /api/v1/kyc/requirements`

Public. Returns five display records:

```json
[
  {
    "documentType": "DRIVING_LICENSE",
    "label": "Valid Driver License",
    "description": "A government-issued driver's license that is currently valid.",
    "requiresExpiry": true
  }
]
```

The display names are `DRIVING_LICENSE` and `NATIONAL_ID`; the versioned API uses
`DRIVING_LICENCE` and `IDENTITY_DOCUMENT`.

## 2. Old Driver status and document row

### `GET /api/v1/kyc/status`

Driver only.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "KYC status retrieved successfully",
  "data": {
    "isComplete": true,
    "isFullyApproved": false,
    "document": {
      "id": "legacy-doc-1",
      "drivingLicenseUrl": "private-document:f1...",
      "drivingLicenseExpiresAt": "2031-12-31T00:00:00.000Z",
      "nationalIdUrl": "private-document:f2...",
      "driverSelfieUrl": "private-document:f3...",
      "proofOfAddressUrl": "private-document:f4...",
      "taxIdUrl": "private-document:f5...",
      "verificationStatus": "PENDING",
      "reviewNote": null,
      "rejectionReason": null,
      "reviewedAt": null,
      "createdAt": "2026-12-10T09:00:00.000Z",
      "updatedAt": "2026-12-10T09:00:00.000Z"
    }
  }
}
```

`isComplete` means a legacy row exists. `isFullyApproved` means the row is `APPROVED`.

### `GET /api/v1/kyc/documents/me`

Driver only. Returns the legacy row directly, or `null`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents retrieved successfully",
  "data": {
    "id": "legacy-doc-1",
    "drivingLicenseUrl": "private-document:f1...",
    "verificationStatus": "PENDING"
  }
}
```

## 3. Old all-five-at-once submission

### `POST /api/v1/kyc/documents`

Driver only. Do not use this for new screens.

```json
{
  "documents": [
    {
      "documentType": "DRIVING_LICENSE",
      "documentUrl": "https://files.example.com/kyc-documents/licence.jpg",
      "expiryDate": "2031-12-31T00:00:00Z"
    },
    {
      "documentType": "NATIONAL_ID",
      "documentUrl": "https://files.example.com/kyc-documents/id.jpg"
    },
    {
      "documentType": "DRIVER_SELFIE",
      "documentUrl": "https://files.example.com/kyc-documents/selfie.jpg"
    },
    {
      "documentType": "PROOF_OF_ADDRESS",
      "documentUrl": "https://files.example.com/kyc-documents/address.pdf"
    },
    {
      "documentType": "TAX_ID",
      "documentUrl": "https://files.example.com/kyc-documents/tax.pdf"
    }
  ]
}
```

Rules:

- All five types are required, exactly once each.
- `documentUrl` must be a URL from `POST /api/v1/upload` with `folder=kyc-documents`.
- `expiryDate` is required for `DRIVING_LICENSE` and optional for the others.
- Unknown types, duplicates, missing types and missing licence expiry are `422`.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "KYC documents submitted successfully",
  "data": {
    "message": "All 7 KYC documents submitted successfully. Your application is now under review.",
    "document": {
      "id": "legacy-doc-1",
      "drivingLicenseUrl": "https://files.example.com/kyc-documents/licence.jpg",
      "verificationStatus": "PENDING"
    }
  }
}
```

The success `message` in the source says "All 7 KYC documents"; the actual schema requires **five**
document types. Treat the data, not that sentence, as authoritative.

## 4. Old Admin queues

| Method | Path | Returns |
|---|---|---|
| GET | `/api/v1/kyc/documents/pending` | Array of Driver profiles whose legacy row is `PENDING` |
| GET | `/api/v1/kyc/documents/all` | Array of Driver profiles with any legacy row |
| GET | `/api/v1/kyc/profiles/pending` | `data.count` + `data.profiles[]`; `UNDER_REVIEW`/`PENDING_DOCS` |
| GET | `/api/v1/kyc/pending` | Paginated users for Driver and/or Operator review |

These lists do not use the versioned pending queue.

## 5. Old document-set review

### `PATCH /api/v1/kyc/documents/:id/review`

Admin only. `:id` is the legacy `DriverDocument.id`.

```json
{
  "verificationStatus": "APPROVED",
  "reviewNote": "Checked against the original"
}
```

```json
{
  "verificationStatus": "REJECTED",
  "rejectionReason": "The identity document is expired"
}
```

Allowed statuses: `APPROVED`, `REJECTED`, `SUSPENDED`, `TEMPORARILY_BLOCKED`. `rejectionReason` is
required for everything except approval; it is 5–500 characters. `reviewNote` is optional, max 500.

`200` returns the updated legacy row in `data`.

This route changes the whole set and can change account/KYC standing. It is not the per-record review
used by `/driver-documents/records/:recordId/review`.

## 6. What reconciliation means

A legacy URL-based licence or identity submission has only one file, so the API cannot tell which
side is front and which is back. Such a version is flagged `reconciliationRequired` and is not
marked `VERIFIED` even if an Admin approved the legacy set.

An Admin resolves the flag with:

`PATCH /api/v1/driver-documents/records/:recordId/reconcile`

Body (at least `{}`):

```json
{
  "reconciliationNote": "Front/back checked against the scanned original",
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00Z",
  "expiresAt": "2031-12-31T00:00:00Z"
}
```

Response:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reconciled successfully",
  "data": {
    "outcome": "APPLIED",
    "record": {},
    "legacyRowUpdated": true
  }
}
```

Rules:

- The record must be flagged; otherwise a change is `409` and no change returns `UNCHANGED`.
- A record still awaiting review must be decided first.
- If the record is current or becomes current, a required expiry must be present and in the future.
- `expiresAt` must be after `issuedAt`.
- `legacyRowUpdated` is true when the legacy row's expiry was corrected.
- A licence/identity approved as a single legacy file can become current only if the legacy row still
  shows it and no newer current version exists.

## 7. Old `private-document:` markers

Legacy routes may return:

```text
"drivingLicenseUrl": "private-document:f1..."
```

This is a file id, not a URL. Use
`GET /api/v1/driver-documents/files/f1.../download-url` to get a signed link, or open `legacyUrl` if
the record says `storage: "LEGACY"`.

## 8. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` | Missing licence expiry, no document row, invalid review state |
| `409` | `CONFLICT` | Whole-set review refused, reconciliation state conflict, private docs not verified, expired docs |
| `422` | `VALIDATION_ERROR` | Duplicate/missing type, bad URL, bad date, short reason |
| `404` | `NOT_FOUND` | Document/driver not found |
| `409` | `LEGACY_FILE` | Private link requested for a legacy file |
