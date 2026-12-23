# Driver Documents: Errors and Edge Cases

## 1. Upload errors

`POST /api/v1/driver-documents/uploads`

| Status | `code` | Cause | Fix |
|---|---|---|---|
| `400` | `NO_FILE` | No `file` field | Attach one |
| `400` | `INVALID_FILE_TYPE` | MIME not JPEG/PNG/WEBP/PDF | Convert the file |
| `400` | `INVALID_FILE_CONTENT` | Content does not match type; PDF selfie | Use the declared real format; selfie must be an image |
| `400` | `VALIDATION_ERROR` | Bad `documentType` or `role`; role not valid for type | Send the correct pair |
| `413` | `FILE_TOO_LARGE` | Over 10 MB | Compress |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private bucket unavailable | Retry later |

## 2. Submit errors

`POST /api/v1/driver-documents`

| Status | `code` | Cause | Fix |
|---|---|---|---|
| `400` | `UNKNOWN_FILE` | Storage key not yours, wrong type/role, or metadata mismatch | Upload again |
| `400` | `UPLOAD_EXPIRED` | Upload older than 23 hours | Upload again |
| `400` | `VALIDATION_ERROR` | Missing role/expiry, extra role, duplicate key, future `issuedAt`, expiry before issue | Correct body |
| `409` | `CONFLICT` | File already submitted; account suspended/deactivated | Check history/status |
| `404` | `NOT_FOUND` | No Driver profile | Complete sign-up |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Storage unavailable | Retry later |

## 3. Review errors

`PATCH /api/v1/driver-documents/records/:recordId/review`

| Status | `code` | Cause |
|---|---|---|
| `404` | `NOT_FOUND` | Record/Driver not found |
| `409` | `CONFLICT` | Not awaiting review, newer version exists, expired, missing side/expiry, flagged for reconciliation, suspended |
| `409` | `CONFLICT` | Legacy document reviewed through the version route |
| `422` | `VALIDATION_ERROR` | Missing/short rejection reason, bad `recordId` |

## 4. Reconciliation errors

`PATCH /api/v1/driver-documents/records/:recordId/reconcile`

| Status | `code` | Cause |
|---|---|---|
| `404` | `NOT_FOUND` | Record not found |
| `409` | `CONFLICT` | Not flagged; still awaiting review; current record lacks/expired expiry; newer current version |
| `400` | `BAD_REQUEST` | Type has no expiry but `expiresAt` sent; `expiresAt` not after `issuedAt` |
| `422` | `VALIDATION_ERROR` | Bad date/id/body |

## 5. Download errors

`GET /api/v1/driver-documents/files/:fileId/download-url`

| Status | `code` | Cause |
|---|---|---|
| `404` | `NOT_FOUND` | File missing/not yours |
| `409` | `LEGACY_FILE` | Legacy file; use `legacyUrl` |
| `429` | `RATE_LIMIT_EXCEEDED` | 60 links/minute exceeded |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage unavailable |

## 6. Edge cases

### A replacement is pending

Show the old `VERIFIED` record as the valid document and the newer `SUBMITTED` record as "under
review". Do not hide the current one.

### A replacement is rejected

The rejected record is history. The old verified version remains current. Resubmit only if the UI
shows the type as rejected or the Driver wants to renew.

### The current version expires

`isExpired: true` and/or `status: "EXPIRED"`. The Driver must submit a new version. A past
`expiresAt` cannot be repaired by editing the record; submit a new one.

### A document is flagged for reconciliation

The Driver sees a pending/flagged version. An Admin resolves it. The Driver does not "fix" the flag by
re-uploading unless the Admin asks for a new file.

### The upload is old

The object is removed/ignored after the retention window (23 hours by default). Upload again; do not
retry submit with the old key.

### The same file is used twice

A storage key can be submitted only once. Upload a separate file for the other side.

### The Legacy KYC row says "7 documents"

The source success message says "All 7", but the schema requires five types. The document row is the
source of truth.

### `private-document:` is not a URL

Strip the prefix and request a signed link. Do not set it as an image `src` directly.

## 7. UI status mapping

| Record state | Badge | Action |
|---|---|---|
| `SUBMITTED` / `UNDER_REVIEW` | Pending | Wait |
| `VERIFIED`, `isExpired: false` | Approved | View |
| `VERIFIED`, `isExpired: true` | Expired | Replace |
| `REJECTED` | Rejected | Show reason; resubmit |
| `RESUBMISSION_REQUIRED` | Action needed | Show reason; resubmit |
| `EXPIRED` | Expired | Replace |
| `SUPERSEDED` | History | No action |
| `RECONCILIATION_REQUIRED` (registration view) | Under admin review | Wait |
