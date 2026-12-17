# Driver and Operator Documents: Which Upload to Use

Identity, company and vehicle documents are **private**. `POST /upload` is only for public files.

## 1. Folder map

Public uploads (`POST /upload`, send the returned URL):

| Portal/use | Folder | Where the URL goes |
|---|---|---|
| Driver profile photo | `avatars` | `PUT /driver-registrations/me` `profilePicture` |
| Operator photo | `fleet-documents` | `PATCH /operator/onboarding/documents` `photoUrl` |
| Vehicle photos | `vehicle-photos` | `POST /operator/vehicles/:id/photos` |
| Association contract | `association-contracts` | `contractDocumentUrl` |
| Support attachment | `support-attachments` | ticket/support payload |

Private uploads (send the returned `storageKey`):

| Portal/use | Upload route | Where the key goes |
|---|---|---|
| Driver identity documents | `POST /driver-documents/uploads` | `POST /driver-documents` `storageKey` |
| Operator company documents | `POST /operator/documents/uploads` | `PATCH /operator/onboarding/documents` `...Key` fields |
| Operator signature | `POST /operator/documents/uploads` (`documentType=SIGNATURE`) | `POST /operator/onboarding/submit` `signatureKey` |
| Operator licence renewal evidence | `POST /operator/documents/uploads` | `PATCH /operator/licence` `documentKey` |
| Vehicle documents | `POST /operator/vehicles/documents/uploads` | vehicle `...Key` fields and document `storageKey` |

## 2. Upload

`POST /api/v1/upload`

`multipart/form-data`:

| Field | Value |
|---|---|
| `file` | JPEG, PNG, WEBP or PDF |
| `folder` | One of the folders above |

`201` returns `data.url`. Save the URL, not the `key`.

For multiple files:

`POST /api/v1/upload/multiple` with `files` (max 10) and `folder`. `201` returns an array in `data`.

## 3. Private documents

Do **not** use `/upload` for these; public URLs are refused.

| Owner | Upload fields | Open a file |
|---|---|---|
| Driver | `documentType`, `role`, `file` | `GET /driver-documents/files/:fileId/download-url` |
| Operator | `documentType`, `file` | `GET /operator/documents/:documentId/download-url` |
| Vehicle | `file` | `GET /operator/vehicles/:id/documents/:documentId/download-url` |

Uploads return no URL. Field rules:
[folder 04](../04-driver-documents-and-qualifications/README.md) (Driver),
[folder 05](../05-operator-fleet-and-associations/tvde-operator-panel-profile-and-company-documents.md#5-company-documents) (Operator),
[folder 06](../06-vehicles-and-vehicle-documents/operator-panel.md#6-documents) (Vehicle).

## 4. Rules

- Max 10 MB per file.
- Content must match the declared MIME.
- Operator photo, vehicle photos, contracts and attachments are public to anyone with the URL.
- A new version of a document is a new upload; old files remain.
- There is no delete API.
- The URL from upload is required by the target validator; arbitrary external URLs are rejected.

## 5. Errors

| Status | Code | Cause |
|---|---|---|
| `400` | `NO_FILE` / `NO_FILES` | Missing file(s) |
| `400` | `INVALID_FILE_TYPE` | MIME not allowed |
| `400` | `INVALID_FILE_CONTENT` | Mislabelled file |
| `413` | `FILE_TOO_LARGE` | Over 10 MB |
| `422` | `VALIDATION_ERROR` | Unknown folder |
| `429` | `RATE_LIMIT_EXCEEDED` | 30/minute |
