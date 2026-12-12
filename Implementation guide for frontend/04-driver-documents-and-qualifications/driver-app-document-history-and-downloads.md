# Driver App: Document History and Downloads

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Current and latest versions

### `GET /api/v1/driver-documents/me`

`documents` holds exactly five cards, one per mandatory KYC type. `qualifications` holds two more
cards, `GROUP_2` and `CMTVDE`, with the same shape. Render both lists; `currentRecord` and
`latestRecord` are `null` until the Driver uploads one.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents retrieved successfully",
  "data": {
    "documents": [
      {
        "type": "DRIVING_LICENCE",
        "currentRecord": {
          "id": "d4f1...",
          "type": "DRIVING_LICENCE",
          "version": 1,
          "status": "VERIFIED",
          "isCurrent": true,
          "isExpired": false,
          "acceptedInReview": false,
          "documentNumber": "L-1234567",
          "issuedAt": "2021-01-15T00:00:00.000Z",
          "expiresAt": "2031-12-31T00:00:00.000Z",
          "submittedAt": "2026-12-10T09:00:00.000Z",
          "createdAt": "2026-12-10T09:00:00.000Z",
          "reviewedAt": "2026-12-10T10:00:00.000Z",
          "rejectionReason": null,
          "files": [
            {
              "id": "f1...",
              "role": "FRONT",
              "mimeType": "image/jpeg",
              "sizeBytes": 48213,
              "storage": "PRIVATE",
              "legacyUrl": null,
              "downloadPath": "/api/v1/driver-documents/files/f1.../download-url"
            }
          ]
        },
        "latestRecord": null
      },
      {
        "type": "IDENTITY_DOCUMENT",
        "currentRecord": null,
        "latestRecord": null
      },
      {
        "type": "DRIVER_SELFIE",
        "currentRecord": null,
        "latestRecord": null
      },
      {
        "type": "PROOF_OF_ADDRESS",
        "currentRecord": null,
        "latestRecord": null
      },
      {
        "type": "TAX_ID",
        "currentRecord": null,
        "latestRecord": null
      }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `currentRecord` | The version in force, or `null` |
| `latestRecord` | A newer version awaiting review, or `null` |

A card can show:
- only `currentRecord`: approved and in force;
- only `latestRecord`: a replacement is pending, with no current version;
- both: a verified version is in force while a newer one is reviewed.

## 2. Full history

### `GET /api/v1/driver-documents/me/history`

Query:

| Field | Rules |
|---|---|
| `type` | One `DriverDocumentType` |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 50 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document history retrieved successfully",
  "data": {
    "items": [
      {
        "id": "d4f1...",
        "type": "DRIVING_LICENCE",
        "version": 1,
        "status": "REJECTED",
        "isCurrent": false,
        "isExpired": false,
        "acceptedInReview": false,
        "documentNumber": "L-1234567",
        "issuedAt": "2021-01-15T00:00:00.000Z",
        "expiresAt": "2031-12-31T00:00:00.000Z",
        "submittedAt": "2026-12-10T09:00:00.000Z",
        "createdAt": "2026-12-10T09:00:00.000Z",
        "reviewedAt": "2026-12-10T11:00:00.000Z",
        "rejectionReason": "The back side is unreadable",
        "files": []
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 50,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

Ordering is by type, then oldest version first.

## 3. Preview a private file

`GET /api/v1/driver-documents/files/:fileId/download-url`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Download link created",
  "data": {
    "url": "https://private-storage.example.com/...",
    "expiresAt": "2026-12-10T10:02:00.000Z"
  }
}
```

Rules:

- The link lasts 120 seconds by default. Request it when the user taps the file.
- Use it exactly as returned. Do not add your Bearer token, change the host or alter the query.
- Images open inline; PDFs download.
- Do not store, log or share it.
- A file you do not own returns `404`.

For a file with `storage: "LEGACY"`, open `legacyUrl` instead. Asking for a private link returns
`409 LEGACY_FILE`.

## 4. `private-document:<fileId>` markers

Older views such as `GET /api/v1/drivers/me` or `GET /api/v1/kyc/documents/me` may return
`private-document:<fileId>` in a URL field. It is not a link.

```text
"drivingLicenseUrl": "private-document:f1..."
```

Strip the prefix and call the download-url route with `f1...`.

## 5. UI rules

- Show `VERIFIED` as approved; show `SUBMITTED` as awaiting review.
- Show `REJECTED` with `rejectionReason` and a Resubmit button.
- Show `EXPIRED` / `EXPIRY_MISSING` as blocking and prompt a new version.
- If `currentRecord` and `latestRecord` both exist, label the newer one "Under review" and keep the
  current one as the valid document.
- Do not derive expiry from the current date on the client; use `isExpired` and `status`.
- Do not show a file link before the user taps the file.

## 6. Errors

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token | Refresh or sign in |
| `404` | `NOT_FOUND` | File/record not yours or missing | Reload |
| `409` | `LEGACY_FILE` | Legacy file has no private link | Open `legacyUrl` |
| `422` | `VALIDATION_ERROR` | Bad `fileId`/query | Fix request |
| `429` | `RATE_LIMIT_EXCEEDED` | More than 60 links/minute | Wait |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage unavailable | Try later |
