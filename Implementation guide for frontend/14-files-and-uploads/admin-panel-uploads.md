# Admin Panel: Uploads

For the Admin panel developer. All paths start with `/api/v1`.

Admins use the same public upload API as other roles. There is no Admin-only upload endpoint.

## 1. Upload a support attachment

`POST /api/v1/upload`

`multipart/form-data`:

```text
file: <image or PDF>
folder: support-attachments
```

`201` returns `data.url` and metadata.

The current support ticket routes do **not** accept an attachment field. If the product needs
attachments on tickets, the uploaded URL must be stored by a backend endpoint that accepts it; the
current `CreateTicket`/`AddTicketMessage` schemas only take text. Do not assume the ticket API stores
an uploaded file.

## 2. Reviewing Operator/Driver files

- Operator documents and vehicle documents are public URLs; open them directly.
- Driver identity documents are private; request a signed link:
  `GET /api/v1/driver-documents/files/:fileId/download-url`.
- Do not re-upload a document to view it.

## 3. Avatar

Admins can call `PATCH /profile/me`? No: profile update is only Customer/Driver. There is no Admin
avatar update route.

## 4. Limits

- 10 MB per file.
- JPEG/PNG/WEBP/PDF.
- 30 uploads/minute.
- `folder` must be allowed.

## 5. Errors

| Status | Code | Cause |
|---|---|---|
| `400` | `NO_FILE` | Missing file |
| `400` | `INVALID_FILE_TYPE` | Bad MIME |
| `413` | `FILE_TOO_LARGE` | Over 10 MB |
| `422` | `VALIDATION_ERROR` | Bad folder |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many |
