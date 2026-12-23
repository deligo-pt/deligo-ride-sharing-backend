# Shared: Upload API

## 1. Authentication

Both upload routes require `Authorization: Bearer <accessToken>`. This is stricter than the older
archived reference, which described the route as public.

## 2. Single upload

`POST /api/v1/upload`

`multipart/form-data`:

| Field | Required | Rule |
|---|---|---|
| `file` | Yes | JPEG, PNG, WEBP, PDF; max 10 MB |
| `folder` | No | Allowed folder; default `general` |

Do not set `Content-Type`; the HTTP client must add the multipart boundary.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File uploaded successfully",
  "data": {
    "key": "avatars/1795943575000-3f6c1d2e-8b4a-4c1f-9a7d-2e5b8c9d0a1f.jpg",
    "url": "https://files.example.com/avatars/1795943575000-3f6c1d2e-8b4a-4c1f-9a7d-2e5b8c9d0a1f.jpg",
    "originalName": "me.jpg",
    "mimetype": "image/jpeg",
    "size": 48213
  }
}
```

Use `url` in the target endpoint. `key` is storage metadata.

## 3. Multiple upload

`POST /api/v1/upload/multiple`

`multipart/form-data`:

| Field | Rule |
|---|---|
| `files` | 1–10 files |
| `folder` | Same as single |

`201` returns an array in `data`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "2 file(s) uploaded successfully",
  "data": [
    { "key": "...", "url": "...", "originalName": "...", "mimetype": "...", "size": 1 }
  ]
}
```

If one file fails, the whole request fails and successfully uploaded files from that request are
deleted (best effort).

## 4. Folders

`avatars`, `kyc-documents`, `fleet-documents`, `vehicle-photos`, `vehicle-documents`,
`support-attachments`, `association-contracts`, `general`.

`kyc-documents` and `vehicle-documents` are still accepted as folder names, and `fleet-documents`
holds the Operator photo, but no document field accepts a public URL any more. See
[which upload to use](driver-and-operator-documents.md).

## 5. File checks

- MIME allow-list: JPEG/JPG, PNG, WEBP, PDF.
- Max 10 MB.
- The target validators require a URL from our storage and, for some fields, a specific folder.
- A `file` with a wrong extension but valid content is judged by content type in the upload service.

## 6. Errors

| Status | Code | Cause |
|---|---|---|
| `400` | `NO_FILE` / `NO_FILES` | Missing field |
| `400` | `INVALID_FILE_TYPE` | Not allowed |
| `413` | `FILE_TOO_LARGE` | > 10 MB |
| `422` | `VALIDATION_ERROR` | Bad folder |
| `429` | `RATE_LIMIT_EXCEEDED` | 30/minute |
| `500` | `INTERNAL_SERVER_ERROR` | Storage failure |
