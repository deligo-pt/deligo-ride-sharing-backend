# File Upload

## Navigation

- Module Purpose
- Panels That Use This Module
- Upload Folders
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Driver and KYC, Vehicle Management, Operator Onboarding, User and Profile, Common Workflows.

## Module Purpose

File Upload stores images and PDFs and returns a URL. Other APIs accept only those URLs (KYC documents, vehicle photos and documents, Operator documents, profile avatar). Uploading is always a separate first step.

## Panels That Use This Module

| Panel | What it uses uploads for |
|---|---|
| Driver Panel | KYC documents, vehicle photos, vehicle registration and insurance documents. |
| TVDE Operator Panel | Operator onboarding documents, photo, signature, and association contract documents (`association-contracts`). |
| Fleet Manager Panel | Association contract documents (`association-contracts`) when the Operator granted the invite/review permission. |
| Customer Panel | Profile avatar. |
| Admin and Super Admin panels | Any signed-in account can upload, but no Admin API needs a file today. |

## Upload Folders

| Folder | Accepted by | Enforced by the receiving API |
|---|---|---|
| `kyc-documents` | KYC document submission | Yes |
| `vehicle-photos` | Save vehicle photos | Yes |
| `vehicle-documents` | Vehicle registration and insurance documents | Yes |
| `avatars` | Profile avatar | Yes |
| `fleet-documents` | Operator onboarding files (advice only) | No: any URL from our storage is accepted |
| `support-attachments` | Nothing today | Not used by any endpoint |
| `general` | Default folder | Not accepted where a folder is enforced |

**Enforced** means the receiving API answers `422` if the URL comes from another folder.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Upload a single file | POST | `/api/v1/upload` | All panels |
| Upload several files | POST | `/api/v1/upload/multiple` | All panels |

## API Reference

### Upload a single file

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/upload` |
| **Purpose** | Uploads one image or PDF and returns its storage URL, to be sent to another API (KYC, vehicle, avatar, Operator documents). |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: multipart/form-data` (set automatically by the browser / HTTP client) |
| **Postman** | 08 - Shared Resources › File upload › Upload a single file |

Uploads one file as **multipart/form-data** (field `file`) and returns its storage URL. Choose the `folder` field first: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general`. Other endpoints only accept URLs from the folder they expect. JPEG, PNG, WEBP or PDF, max **10 MB**. Do not set `Content-Type` yourself: the HTTP client adds the multipart boundary.

**Request body**

`multipart/form-data` fields:

| Field | Type | Description |
|---|---|---|
| `file` | file | The file. JPEG, PNG, WEBP or PDF, max 10 MB. |
| `folder` | text | Target folder: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general` (default). |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File uploaded successfully",
  "data": {
    "key": "kyc-documents/1733000000000-license.jpg",
    "url": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
    "originalName": "license.jpg",
    "mimetype": "image/jpeg",
    "size": 245123
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `NO_FILE` | No file in the `file` field. |
| 400 | `INVALID_FILE_TYPE` | Not JPEG / PNG / WEBP / PDF. |
| 413 | `FILE_TOO_LARGE` | Over 10 MB. |
| 422 | `VALIDATION_ERROR` | Unknown `folder`. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 30 uploads per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Validation rules (backend)**

- The allowed MIME types are `image/jpeg`, `image/jpg`, `image/png`, `image/webp` and `application/pdf` (`400 INVALID_FILE_TYPE`). The type comes from the request header sent with the file, not from inspecting the file content.
- A file over 10 MB answers `413 FILE_TOO_LARGE`.
- An invalid `folder` is `422`.

**Business rules (backend)**

- Any signed-in account can upload to any folder. The folder only decides where the file is stored and which later API accepts the URL.
- The file name is replaced by a generated name inside the folder; the extension is kept.
- Rate limit: 30 uploads per minute per user or IP.

**Side effects**

- Stores the file in the object storage and returns the key and the public URL. Nothing is linked to the account until the URL is sent to another API. Unused uploads are not cleaned up by an API.

**Frontend integration notes (recommendations)**

- Send the file first, then the URL: upload, take `data.url`, and send it in the business request.
- Do not set `Content-Type` yourself. Use `FormData` and let the browser add the boundary.
- Choose the folder that the next API expects (see the folder rules in this page).

Related Documentation: API Error Handling.

### Upload several files

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/upload/multiple` |
| **Purpose** | Uploads up to 10 files in one request, for example vehicle photos. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: multipart/form-data` (set automatically by the browser / HTTP client) |
| **Postman** | 08 - Shared Resources › File upload › Upload several files |

Uploads up to **10** files (multipart field `files`, repeat the row) to one folder. If any file fails, none are kept.

**Request body**

`multipart/form-data` fields:

| Field | Type | Description |
|---|---|---|
| `files` | file | Up to 10 files (repeat the field). JPEG, PNG, WEBP or PDF, max 10 MB each. |
| `folder` | text | Target folder: `kyc-documents`, `vehicle-photos`, `vehicle-documents`, `avatars`, `fleet-documents`, `support-attachments` or `general` (default). |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "2 file(s) uploaded successfully",
  "data": [
    {
      "key": "...",
      "url": "...",
      "originalName": "a.jpg",
      "mimetype": "image/jpeg",
      "size": 1000
    }
  ]
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `NO_FILES` | No file in the `files` field. |
| 400 | `INVALID_FILE_TYPE` | Not JPEG / PNG / WEBP / PDF. |
| 413 | `FILE_TOO_LARGE` | A file is over 10 MB. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- All files go to one folder. If one file fails, the files already stored by this request are removed and the whole request fails.
- More than 10 files, or a different field name, is rejected by the upload parser (`400`, code from the parser).

**Frontend integration notes (recommendations)**

- Show per-file progress locally; the backend answers once for the whole batch.

Related Documentation: API Error Handling.

## Related Modules

- Driver and KYC, Vehicle Management, Operator Onboarding, User and Profile: the APIs that consume the returned URL.

## Frontend Implementation Notes

- Upload first, then call the business API with the returned `data.url`. Keep the URL in form state until the business call succeeds.
- Validate type (JPEG, PNG, WEBP, PDF) and size (10 MB) in the browser to give instant feedback; the backend enforces them again.
- Read the file type from the file you choose, but note that the backend trusts the type sent with the upload, not the content.
- Handle `429` ("Too many uploads"): 30 uploads per minute.
- The public URL is returned as stored. Whether it is publicly readable without authentication depends on the storage configuration (Not verified).
