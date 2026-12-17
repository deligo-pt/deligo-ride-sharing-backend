# Admin Panel: Document Verification and Reconciliation

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## Permissions

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /driver-documents/records/pending`, `GET /driver-documents/drivers/:driverProfileId` | `admin:driver-document:view` | none |
| `GET /driver-documents/files/:fileId/download-url` | `admin:driver-document:download` | `SENSITIVE_DATA_ACCESS` (`X-Step-Up-Token`, [step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)) |
| `PATCH /driver-documents/records/:recordId/review`, `.../reconcile` | `admin:driver-document:verify` | none |

## 1. Two queues

| Queue | Endpoint | Use |
|---|---|---|
| Across all Drivers | `GET /api/v1/driver-documents/records/pending` | Oldest submissions first |
| One Driver | `GET /api/v1/driver-documents/drivers/:driverProfileId` | Every version, including history |

The pending queue is the daily review screen. The per-Driver list is the detail/history screen.

## 2. Pending queue

### `GET /api/v1/driver-documents/records/pending`

Query: `page` (default 1), `limit` (default 20, max 100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents awaiting review retrieved successfully",
  "data": {
    "items": [
      {
        "id": "rec1...",
        "driverProfileId": "d1...",
        "userId": "u1...",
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
          { "id": "f1...", "role": "FRONT", "mimeType": "image/jpeg", "sizeBytes": 48213 }
        ]
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

The pending queue includes only records with `SUBMITTED` or `UNDER_REVIEW`, `reviewedAt: null`, and
at least one private file. It excludes legacy-only records; review those through the KYC routes.

## 3. One Driver's records

### `GET /api/v1/driver-documents/drivers/:driverProfileId`

Query:

| Field | Rules |
|---|---|
| `type` | One document type |
| `reconciliationRequired` | `true` or `false` |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 50 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver documents retrieved successfully",
  "data": {
    "driverProfileId": "d1...",
    "userId": "u1...",
    "items": [
      {
        "id": "rec1...",
        "type": "DRIVING_LICENCE",
        "version": 1,
        "status": "SUBMITTED",
        "isCurrent": false,
        "isExpired": false,
        "acceptedInReview": false,
        "documentNumber": "L-1234567",
        "issuedAt": "2021-01-15T00:00:00.000Z",
        "expiresAt": "2031-12-31T00:00:00.000Z",
        "submittedAt": "2026-12-10T09:00:00.000Z",
        "createdAt": "2026-12-10T09:00:00.000Z",
        "reviewedAt": null,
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
        ],
        "driverProfileId": "d1...",
        "uploadedById": "u1...",
        "reviewedById": null,
        "reconciliationRequired": false,
        "reconciliationReason": null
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

## 4. Review one record

### `PATCH /api/v1/driver-documents/records/:recordId/review`

Approve:

```json
{ "decision": "APPROVED" }
```

Reject:

```json
{
  "decision": "REJECTED",
  "rejectionReason": "The expiry date is unreadable"
}
```

`rejectionReason` is required for rejection, 5–500 characters.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reviewed",
  "data": {
    "outcome": "APPLIED",
    "record": {
      "id": "rec1...",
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
      "files": []
    },
    "legacyProjection": {
      "outcome": "PROJECTED",
      "problems": []
    }
  }
}
```

`outcome` is `APPLIED` or `UNCHANGED`. A second review of the same decision returns `UNCHANGED` and
the controller message `Document was already reviewed`.

### What a decision does

| Decision | Effect |
|---|---|
| Approve | The version becomes `VERIFIED` and current. Previous verified version is superseded. |
| Approve | KYC is **not** approved automatically. |
| Reject | The record becomes `REJECTED`; `rejectionReason` is stored. |
| Reject | If this is an onboarding Driver and no verified version of the type exists, `kycStatus` becomes `REJECTED`. |
| Reject | The Driver stays signed in and can resubmit. |

The Driver receives a notification on `APPLIED`.

### 409 conditions

- The record is not awaiting review.
- A newer version already exists.
- The document is expired.
- The record is missing a required side or expiry.
- The record is flagged for reconciliation.
- The account or documents are suspended.

## 5. Private file links

Use the same download route as the Driver:

`GET /api/v1/driver-documents/files/:fileId/download-url`

- `data.url` lasts 120 seconds.
- Do not send `Authorization` when opening it.
- Admin requests are audited.
- `storage: "LEGACY"` means open `legacyUrl`; a private link request is `409 LEGACY_FILE`.
- The pending queue's files carry no `storage` field and are private.

Full rules: [shared-private-file-downloads.md](shared-private-file-downloads.md).

## 6. Reconcile a flagged record

Older URL-based submissions can carry a version flagged `reconciliationRequired` because a single
file cannot identify a front/back side.

### `PATCH /api/v1/driver-documents/records/:recordId/reconcile`

Send at least `{}`.

```json
{
  "reconciliationNote": "Checked the front and back against the original",
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00Z",
  "expiresAt": "2031-12-31T00:00:00Z"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reconciled successfully",
  "data": {
    "outcome": "APPLIED",
    "record": {
      "id": "rec1...",
      "type": "DRIVING_LICENCE",
      "status": "VERIFIED",
      "isCurrent": true,
      "reconciliationRequired": false,
      "reconciliationReason": "Reconciled ...",
      "files": []
    },
    "legacyRowUpdated": true
  }
}
```

Rules:

- The record must be flagged for reconciliation. A non-flagged record with no changes returns
  `UNCHANGED`; changing its fields is `409`.
- A record still awaiting review must be decided first.
- If the record is or becomes current, it needs an expiry when the type requires one, and the expiry
  must be in the future.
- `issuedAt` cannot be in the future; `expiresAt` must be after it.
- A licence/identity version approved as a single legacy file can become current only if the legacy
  row still shows it and no newer current version exists.
- The original review and reconciliation history remain in `reconciliationReason`.
- `legacyRowUpdated` is true when the legacy `DriverDocument` row's expiry was corrected.

## 7. Review-screen order

```text
1. Open pending queue
2. Open one Driver's records
3. Request a link for each file; view both sides
4. Approve or reject each record
5. If a record is flagged, reconcile it after review
6. Complete the Driver registration
7. Decide KYC
```

Do not approve KYC before all five documents are `VERIFIED` and the registration is complete.

## 8. Errors

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `403` | `RBAC_PERMISSION_DENIED` | Missing `admin:*` permission | Hide or disable the action |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Download link without a valid step-up token | Ask for the code, retry once |
| `404` | `NOT_FOUND` | Record/file/Driver missing | Reload |
| `409` | `CONFLICT` | Not awaiting review, newer version, expired, missing side/expiry, reconciliation, suspended | Reload and show `message` |
| `409` | `LEGACY_FILE` | Private link requested for a legacy file | Open `legacyUrl` |
| `422` | `VALIDATION_ERROR` | Short rejection reason, bad id/body | Map fields |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage unavailable | Try later |
| `429` | `RATE_LIMIT_EXCEEDED` | More than 60 download links/minute | Wait |

## Qualification certificates

`GROUP_2` and `CMTVDE` uploads arrive in the same pending queue and use the same review route. Check
the issue and expiry dates against the file. Approving or rejecting one changes ride eligibility only,
never `kycStatus`.

The criminal record and IMT registration are not uploads. Record them with
[`PATCH /admin/driver-eligibility/:driverProfileId/compliance`](../08-driver-eligibility-management/admin-panel.md#compliance-verification).
