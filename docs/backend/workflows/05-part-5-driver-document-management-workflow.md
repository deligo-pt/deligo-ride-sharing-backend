# Part 5 — Driver Document Management Workflow

> Derived from `src/modules/driver-document/*`, `src/middlewares/{uploadMiddleware,rateLimiter}.ts`,
> `src/utils/private-storage.util.ts`, and `prisma/schema/driver-documents.prisma`.

## Purpose & Scope

Versioned, private storage of Driver KYC documents (driving licence, identity document, selfie,
proof of address, tax ID), each with its own verification status, front/back files, expiry, and an
append-only version history. A legacy flattened `DriverDocument` row is kept in sync (projection) for
backward compatibility with the eligibility engine and pre-Part-5 Drivers.

## Actors & Roles

| Actor | Role |
|---|---|
| `DRIVER` | Uploads private files, submits documents, downloads own files. |
| `ADMIN` / `SUPER_ADMIN` | Reviews pending versions, reconciles records, downloads. |

## Preconditions

- A `RUSTFS_PRIVATE_BUCKET` and `RUSTFS_SIGNING_ENDPOINT` are configured (blank disables uploads and
  signed downloads respectively).
- The Driver has a `DriverProfile`.

## Step-by-Step Flow

### Upload & submit (private bucket)

```
POST /driver-documents/uploads                → store a file in the private bucket (returns fileId)
POST /driver-documents/                       → submit a document version (attach fileIds, expiry)
GET  /driver-documents/me                     → my documents
GET  /driver-documents/me/history             → version history
GET  /driver-documents/files/:fileId/download-url → signed, short-lived download URL
```

Each document type has a side model: `DRIVING_LICENCE` and `IDENTITY_DOCUMENT` need FRONT and BACK;
the others are SINGLE. Only the first version becomes `isCurrent` on verification.

### Admin review

```
GET  /driver-documents/records/pending        → pending versions
PATCH /driver-documents/records/:recordId/review   → VERIFIED / REJECTED / RESUBMISSION_REQUIRED
PATCH /driver-documents/records/:recordId/reconcile → fix a legacy/new-model mismatch
GET  /driver-documents/drivers/:driverProfileId     → per-driver records
```

## State Transitions

`DocumentVerificationStatus`: `SUBMITTED → UNDER_REVIEW → VERIFIED` · `REJECTED`,
`RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`. Replacing a document supersedes the previous
current version (it becomes `SUPERSEDED`), preserving every file and its review history. A verified
version stays current/valid while its replacement is pending.

## Side Effects / Hooks / Redis & Audit

- **Eligibility recalc:** `reviewVersion` and `reconcileRecord` call
  `observeDriverByUserId(..., 'DOCUMENT_REVIEW')`.
- The legacy `DriverDocument` row is rewritten as a projection of the verified current versions so
  the central eligibility engine reads one consistent source.
- Private uploads store SHA-256 and MIME; downloads are signed for the configured address with a
  1–300 s TTL; admin downloads are audited.

## Failure & Edge-Case Handling

- A licence without an expiry (or an impossible expiry) is refused at submit.
- An expired document cannot be approved.
- Review of a legacy/versioned record is refused when the account is barred.
- Missing files, bad MIME, wrong folder, oversized batch and rate limits are rejected (validation +
  rate limiter).
- Private files are referenced by `fileId`; keys/URLs are never exposed to the client.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| POST | `/api/v1/driver-documents/uploads` | DRIVER |
| POST | `/api/v1/driver-documents/` | DRIVER |
| GET | `/api/v1/driver-documents/me`, `/me/history` | DRIVER |
| GET | `/api/v1/driver-documents/files/:fileId/download-url` | DRIVER, ADMIN |
| GET | `/api/v1/driver-documents/records/pending`, `/drivers/:driverProfileId` | ADMIN |
| PATCH | `/api/v1/driver-documents/records/:recordId/review`, `/reconcile` | ADMIN |
