# Driver and Operator: Public Document Uploads

This page covers public uploads used by Driver registration (avatar), Operator onboarding, vehicles,
contracts and support. Driver identity documents use the private API instead.

## 1. Folder map

| Portal/use | Folder | Where the URL goes |
|---|---|---|
| Driver profile photo | `avatars` | `PUT /driver-registrations/me` `profilePicture` |
| Operator photo | `fleet-documents` | `PATCH /operator/onboarding/documents` `photoUrl` |
| Operator company documents | `fleet-documents` | `...Url` fields |
| Operator signature | `fleet-documents` | `POST /operator/onboarding/submit` `signatureUrl` |
| Vehicle photos | `vehicle-photos` | `POST /operator/vehicles/:id/photos` |
| Vehicle documents | `vehicle-documents` | vehicle document `fileUrl` |
| Association contract | `association-contracts` | `contractDocumentUrl` |
| Support attachment | `support-attachments` | ticket/support payload |
| Driver identity documents | **private** | `POST /driver-documents/uploads` |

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

## 3. Driver identity documents

Do **not** use `/upload` for these. Use:

1. `POST /api/v1/driver-documents/uploads` with `documentType`, `role`, `file`;
2. `POST /api/v1/driver-documents` with the returned `storageKey`.

The private route returns no URL and stores the file in private storage. See
[folder 04](../04-driver-documents-and-qualifications/README.md).

## 4. Rules

- Max 10 MB per file.
- Content must match the declared MIME.
- Operator/vehicle/contract files are public to anyone with the URL.
- A new version of a public document is a new upload; old files remain.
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
