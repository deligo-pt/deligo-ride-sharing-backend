# Customer App: Avatar Upload

## 1. Upload

`POST /api/v1/upload`

`multipart/form-data`:

| Field | Value |
|---|---|
| `file` | JPEG, PNG or WEBP (PDF accepted by the API but not usable as an avatar) |
| `folder` | `avatars` |

Requires a Bearer token.

Do not set `Content-Type` manually; let the HTTP library add the boundary.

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

## 2. Save it

`PATCH /api/v1/profile/me`

```json
{ "avatar": "<data.url>" }
```

The URL must point to the `avatars` folder. The response is the full profile with `avatar` set.

## 3. UI rules

- Compress/resize before upload; 10 MB max.
- Show progress.
- On success, save the URL; do not store the `key` as the avatar.
- If the profile update fails, the file is already uploaded; retry the PATCH, not the upload.
- A replaced avatar leaves the old file in storage; there is no delete API.

## 4. Errors

| Status | Code | Cause |
|---|---|---|
| `400` | `NO_FILE` | No file field |
| `400` | `INVALID_FILE_TYPE` | Unsupported MIME |
| `400` | `INVALID_FILE_CONTENT` | Content/type mismatch |
| `413` | `FILE_TOO_LARGE` | Over 10 MB |
| `422` | `VALIDATION_ERROR` | Bad folder |
| `429` | `RATE_LIMIT_EXCEEDED` | 30/minute |
