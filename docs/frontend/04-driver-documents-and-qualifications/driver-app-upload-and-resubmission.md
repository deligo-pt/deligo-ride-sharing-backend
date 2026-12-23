# Driver App: Upload and Resubmission

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

This is the write side of the private document system. Use `/driver-documents`; do not use
`POST /api/v1/upload` for identity documents.

## 1. The upload/submit pair

Every document version needs two calls:

```text
POST /driver-documents/uploads   (one file at a time)
POST /driver-documents           (version with one or two storage keys)
```

The upload call writes only to private storage. It creates no database record. The submit call creates
the version.

## 2. Upload one file

### `POST /api/v1/driver-documents/uploads`

`multipart/form-data` with exactly:

| Field | Value |
|---|---|
| `documentType` | `DRIVING_LICENCE`, `IDENTITY_DOCUMENT`, `DRIVER_SELFIE`, `PROOF_OF_ADDRESS`, `TAX_ID`, `GROUP_2`, `CMTVDE` |
| `role` | `FRONT`, `BACK`, `SINGLE` |
| `file` | JPEG, PNG, WEBP or PDF, max 10 MB |

The role must belong to the type:

| Type | Allowed role |
|---|---|
| `DRIVING_LICENCE` | `FRONT`, `BACK` |
| `IDENTITY_DOCUMENT` | `FRONT`, `BACK` |
| `DRIVER_SELFIE` | `SINGLE` |
| `PROOF_OF_ADDRESS` | `SINGLE` |
| `TAX_ID` | `SINGLE` |
| `GROUP_2` | `SINGLE` |
| `CMTVDE` | `SINGLE` |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document file uploaded successfully",
  "data": {
    "storageKey": "driver-documents/3f3a.../DRIVING_LICENCE/1a2b....jpg",
    "documentType": "DRIVING_LICENCE",
    "role": "FRONT",
    "mimeType": "image/jpeg",
    "sizeBytes": 48213,
    "contentSha256": "8f14e45fceea167a5a36dedd4bea2543..."
  }
}
```

No URL is returned. Keep `storageKey`. The object metadata records the uploader, type and role; the
submit call verifies them.

For a two-sided document, call uploads twice, once for `FRONT` and once for `BACK`.

## 3. Submit a document version

### `POST /api/v1/driver-documents`

```json
{
  "documentType": "DRIVING_LICENCE",
  "expiresAt": "2031-12-31T00:00:00Z",
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00Z",
  "files": [
    { "role": "FRONT", "storageKey": "driver-documents/.../front.jpg" },
    { "role": "BACK", "storageKey": "driver-documents/.../back.jpg" }
  ]
}
```

| Field | Required | Rule |
|---|---|---|
| `documentType` | Yes | One of the seven types above |
| `files` | Yes | 1–2 entries; exactly the roles for the type; distinct storage keys |
| `expiresAt` | For licence and certificates | ISO UTC; required for `DRIVING_LICENCE`, `GROUP_2`, `CMTVDE` |
| `issuedAt` | For certificates | ISO UTC; not in the future; required for `GROUP_2`, `CMTVDE` |
| `documentNumber` | No | Max 64 characters |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document submitted for review",
  "data": {
    "record": {
      "id": "d4f1...",
      "driverProfileId": "3f3a...",
      "type": "DRIVING_LICENCE",
      "version": 1,
      "status": "SUBMITTED",
      "isCurrent": false,
      "expiresAt": "2031-12-31T00:00:00.000Z",
      "documentNumber": "L-1234567",
      "issuedAt": "2021-01-15T00:00:00.000Z",
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "reviewedAt": null,
      "rejectionReason": null,
      "files": [
        { "id": "f1...", "role": "FRONT", "mimeType": "image/jpeg", "sizeBytes": 48213 },
        { "id": "f2...", "role": "BACK", "mimeType": "image/jpeg", "sizeBytes": 47112 }
      ]
    },
    "legacyProjection": {
      "outcome": "PROJECTED",
      "problems": []
    }
  }
}
```

`legacyProjection` is internal. Do not render it. If `outcome` is `RECONCILIATION_REQUIRED`, the Admin
will see the record flagged; the Driver does not need to act on that field.

Rules:

- Submit within 23 hours of uploading. Older uploads return `400 UPLOAD_EXPIRED`; upload again.
- Submitting the same type again creates a new version.
- A submitted version is not current until an Admin verifies it.
- The previous verified version stays current while the new one is pending.
- `kycStatus` moves to `PENDING_DOCS`, then `UNDER_REVIEW` when all five are complete.
- An approved Driver's KYC is not changed by submitting a replacement.

## 4. Required documents

| Type | What to upload |
|---|---|
| `DRIVING_LICENCE` | Front and back, plus expiry |
| `IDENTITY_DOCUMENT` | Front and back |
| `DRIVER_SELFIE` | One clear image, no PDF |
| `PROOF_OF_ADDRESS` | One file |
| `TAX_ID` | One file |

The order does not matter. Upload all five before submitting the Driver registration.

### Certificates needed to take rides

| Type | What to upload |
|---|---|
| `GROUP_2` | Group 2 certificate, with issue and expiry dates |
| `CMTVDE` | CMTVDE/CMT certificate, with issue and expiry dates |

Registration and KYC can complete without them, but the Driver stays ineligible until both are
verified. Ask for them after approval (or alongside the five).

## 5. Resubmission after rejection

1. `GET /api/v1/driver-documents/me` or `/me/history?type=...` to find the rejected record and
   `rejectionReason`.
2. Fix the issue (new photo, correct expiry, correct side).
3. Upload the replacement file(s) with `POST /driver-documents/uploads`.
4. Submit a new version with `POST /driver-documents`.
5. If the Driver registration reopened (`GET /driver-registrations/me` shows `editable: true`),
   resubmit it with `POST /driver-registrations/me/submit`.

A rejected document does not necessarily reopen a registration if a verified version of that type is
still in force. Read `editable` and `checklist` instead of assuming.

## 6. Expiry and resubmission

- `DRIVING_LICENCE` always needs `expiresAt`. A missing date makes the record unusable
  (`EXPIRY_MISSING`).
- Other types may omit it. If present, it must be a real ISO UTC datetime.
- An expired document is never valid, even if it is the current version.
- To renew, submit a new version with the new expiry. The old version stays in history.

## 7. UI checklist

- Ask for the file first, then the document number/issue/expiry fields.
- Disable submit until every required role has a storage key.
- Show the version status after submit: `SUBMITTED`, not `VERIFIED`.
- Do not show a document as approved until `status` is `VERIFIED`.
- Show `rejectionReason` from the record, not only the notification.
- For a two-sided document, show both sides as one card.
- Keep the file picker per side; do not reuse a storage key for two roles.

## 8. Errors

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `400` | `NO_FILE` | No `file` | Attach a file |
| `400` | `INVALID_FILE_TYPE` | MIME type not allowed | Use JPEG/PNG/WEBP/PDF |
| `400` | `INVALID_FILE_CONTENT` | Content does not match type; PDF selfie | Use a real image/PDF; selfie must be an image |
| `400` | `UNKNOWN_FILE` | Storage key is not your upload for this type/role | Upload again |
| `400` | `UPLOAD_EXPIRED` | Upload older than 23 hours | Upload again |
| `409` | `CONFLICT` | This file was already submitted; registration/account state refuses | Check history/state |
| `413` | `FILE_TOO_LARGE` | Over 10 MB | Compress/resize |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage is not configured | Try later |
| `422` | `VALIDATION_ERROR` | Missing role/expiry, bad storage key, future `issuedAt` | Map fields |
