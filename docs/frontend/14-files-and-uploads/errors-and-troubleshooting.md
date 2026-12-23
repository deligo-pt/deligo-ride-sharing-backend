# Uploads: Errors and Troubleshooting

## 1. Error table

| Status | Code | Cause | Fix |
|---|---|---|---|
| `400` | `NO_FILE` | No `file` field | Attach one file |
| `400` | `NO_FILES` | No `files` | Attach 1–10 |
| `400` | `INVALID_FILE_TYPE` | MIME not JPEG/PNG/WEBP/PDF | Convert |
| `400` | `INVALID_FILE_CONTENT` | Content/type mismatch | Re-export |
| `413` | `FILE_TOO_LARGE` | Over 10 MB | Compress/resize |
| `422` | `VALIDATION_ERROR` | Unknown folder | Use allowed folder |
| `429` | `RATE_LIMIT_EXCEEDED` | 30/minute | Wait |
| `500` | `INTERNAL_SERVER_ERROR` | Storage failure | Retry/support |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private storage unavailable | Retry later |

## 2. Common problems

### "File uploaded but the form still says invalid URL"

The target validator requires a URL from our storage and sometimes a specific folder. Use the exact
`data.url`, and upload with the correct folder (for example `avatars`).

### Multipart request fails with 415

Do not manually set `Content-Type: multipart/form-data` without a boundary. Let the client set it.

### PDF avatar

The upload API accepts PDF, but `avatar` is meant to be an image. Use JPEG/PNG/WEBP.

### Driver document upload rejects a valid file

`/driver-documents/uploads` requires `documentType` and `role`; `/upload` does not. Check the route.

### Private link 409 `LEGACY_FILE`

Open `legacyUrl`; there is no private copy.

### Private link expires

Request a new one; do not cache.

### File over 10 MB

Compress/resize. The limit is per file, not per request.

## 3. Folder/field matrix

| Field | Folder |
|---|---|
| Customer/Driver avatar | `avatars` |
| Operator photo | `fleet-documents` |
| Vehicle photos | `vehicle-photos` |
| Operator documents and signature | private route, no folder field |
| Vehicle docs | private route, no folder field |
| Contract | `association-contracts` |
| Support attachment | `support-attachments` |
| Driver identity document | private route, no folder field |

## 4. UI checklist

- Show accepted formats and max size.
- Show upload progress.
- Disable submit until upload completes.
- Keep the returned URL; do not construct URLs.
- Do not use private storage keys as URLs.
