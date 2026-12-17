# 04 — Driver Documents and Qualifications

This folder covers the private Driver document system: five mandatory document types, file uploads,
versioning, expiry, resubmission, private download links, Admin verification and legacy reconciliation.

Shared headers, cookies and errors are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Driver app: upload and resubmission](driver-app-upload-and-resubmission.md) | Driver upload/submit flow and resubmission after a rejection |
| [Driver app: history and downloads](driver-app-document-history-and-downloads.md) | Current/latest versions, history and private file preview |
| [Admin panel: verification and reconciliation](admin-panel-verification-and-reconciliation.md) | Pending queue, record review, rejections, file links and reconciliation |
| [Shared: document types, versions and expiry](shared-document-types-versions-and-expiry.md) | The five types, file roles, status model, version and expiry rules |
| [Shared: private file downloads](shared-private-file-downloads.md) | Signed URLs, legacy files and `private-document:` markers |
| [Legacy KYC documents and reconciliation](legacy-kyc-documents-and-reconciliation.md) | Old `/kyc/documents` API and how old files are handled |
| [Errors and edge cases](errors-and-edge-cases.md) | Domain errors, status codes and UI mapping |

## 2. Endpoint map

### Driver

| Method | Path | Use |
|---|---|---|
| POST | `/api/v1/driver-documents/uploads` | Upload one private file |
| POST | `/api/v1/driver-documents` | Submit a document version |
| GET | `/api/v1/driver-documents/me` | Current and latest version per type |
| GET | `/api/v1/driver-documents/me/history` | Every version, filterable by type |
| GET | `/api/v1/driver-documents/files/:fileId/download-url` | Signed link to a private file |

### Admin

| Method | Path | Use |
|---|---|---|
| GET | `/api/v1/driver-documents/records/pending` | Queue across all Drivers |
| GET | `/api/v1/driver-documents/drivers/:driverProfileId` | Every version for one Driver |
| PATCH | `/api/v1/driver-documents/records/:recordId/review` | Approve/reject one version |
| PATCH | `/api/v1/driver-documents/records/:recordId/reconcile` | Clear a reconciliation flag |
| GET | `/api/v1/driver-documents/files/:fileId/download-url` | Signed link for review |

### Legacy KYC

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/kyc/requirements` | Public labels/help text |
| GET | `/api/v1/kyc/status` | Old Driver KYC status |
| POST | `/api/v1/kyc/documents` | **Retired**: `410 ENDPOINT_RETIRED` |
| GET | `/api/v1/kyc/documents/me` | Old Driver document row |
| GET | `/api/v1/kyc/documents/pending` | Old Admin pending list |
| GET | `/api/v1/kyc/documents/all` | Old Admin all list |
| PATCH | `/api/v1/kyc/documents/:id/review` | Old document-set review |

## 3. The five documents

| `documentType` | Files (`role`) | Expiry |
|---|---|---|
| `DRIVING_LICENCE` | `FRONT` and `BACK` | Required |
| `IDENTITY_DOCUMENT` | `FRONT` and `BACK` | Optional |
| `DRIVER_SELFIE` | `SINGLE` (image only) | Not applicable |
| `PROOF_OF_ADDRESS` | `SINGLE` | Optional |
| `TAX_ID` | `SINGLE` | Optional |

Two further types, `GROUP_2` and `CMTVDE` (one file each, issue and expiry dates required), are
needed for ride eligibility but not for KYC. See
[qualification certificates](shared-document-types-versions-and-expiry.md#qualification-certificates).

`GET /api/v1/kyc/requirements` uses the labels `DRIVING_LICENSE` and `NATIONAL_ID`; those are display
names. Use `DRIVING_LICENCE` and `IDENTITY_DOCUMENT` on `/driver-documents`.

## 4. Record status

| Status | Meaning |
|---|---|
| `SUBMITTED` | Waiting for review |
| `UNDER_REVIEW` | Being reviewed |
| `VERIFIED` | Approved and current (unless a newer version is pending) |
| `REJECTED` | Refused; the Driver must resubmit |
| `RESUBMISSION_REQUIRED` | Refused with a request for a new version |
| `EXPIRED` | Was verified, but its expiry date has passed |
| `SUPERSEDED` | Older version replaced by a newer one |

## 5. Version rules

1. Submitting a type creates the next `version`.
2. A submitted version is **not current**.
3. A verified version becomes current.
4. While a replacement is awaiting review, the previous verified version stays current.
5. Rejecting the replacement changes that record only; the previous verified version stays in force.
6. An expired version is never valid, current or not.
7. Nothing is deleted; history is append-only.

## 6. KYC status effects

While onboarding:

- submitting a document moves `kycStatus` to `PENDING_DOCS`;
- once all five are on file and none is rejected, it moves to `UNDER_REVIEW`;
- a rejected document with no verified version can move it to `REJECTED`;
- approving all documents does not approve KYC; that is a separate review.

For an approved Driver, submitting a replacement does not change KYC. A rejected renewal does not
remove the still-valid verified version.

## 7. Private versus legacy

| Storage | How to open |
|---|---|
| `storage: "PRIVATE"` | Call `downloadPath` / `GET /driver-documents/files/:fileId/download-url` |
| `storage: "LEGACY"` | Open `legacyUrl` |

A signed private URL lasts 120 seconds. Do not add `Authorization` when opening it.
