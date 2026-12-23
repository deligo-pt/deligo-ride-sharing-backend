# Shared: Public vs Private Files

## 1. Public uploads

`POST /api/v1/upload` (and `/upload/multiple`) stores in the public bucket. The returned `url` is
permanent and readable by anyone who has it.

Use for:

- avatars;
- the Operator photo;
- vehicle photos;
- association contracts;
- support attachments.

Do not put an identity, company or vehicle document here, or a signature.

## 2. Private documents

Operator company documents and signatures use `POST /api/v1/operator/documents/uploads`; vehicle
documents use `POST /api/v1/operator/vehicles/documents/uploads`. Both return a `storageKey` and no
URL. Read them with their `.../download-url` routes ([which upload to use](driver-and-operator-documents.md)).
Response fields that are still named `fileUrl`, `signatureUrl` or `...DocumentUrl` hold these keys.
Rows saved before private storage hold a URL, and their download route answers `409 LEGACY_FILE`.

### Driver documents

`POST /api/v1/driver-documents/uploads` stores in private storage and returns only a `storageKey`.
After `POST /api/v1/driver-documents`, preview with:

`GET /api/v1/driver-documents/files/:fileId/download-url`

→ `{ url, expiresAt }`, default 120 seconds.

Rules:

- Do not store/log/share the URL.
- Do not add `Authorization` when opening it.
- `LEGACY` files use `legacyUrl`.
- `private-document:<fileId>` is a marker, not a URL.

## 3. Which URL goes where

| Target | Accepts |
|---|---|
| Customer `avatar` | `avatars` public URL |
| Driver `profilePicture` | `avatars` public URL |
| Operator `photoUrl` | `fleet-documents` public URL |
| Operator company docs and signature | **private** `storageKey`, never a URL |
| Vehicle photos | `vehicle-photos` public URL |
| Vehicle documents | **private** `storageKey`, never a URL |
| Association contract | `association-contracts` public URL |
| Driver identity docs | **private** `storageKey`, never a URL |

## 4. Security rules

- Public files are not access-controlled. Treat the URL as the secret.
- Do not expose private storage keys in UI.
- Admin private-link requests are audited.
- A signed link cannot be refreshed by editing it; request a new one.
- Deleting files is not exposed. Replacing a document creates a new version/URL.

## 5. UI rules

- Use a file picker with the correct accept types.
- Show the 10 MB limit before upload.
- After upload, immediately save the URL to the domain object.
- If the save fails, keep the URL for retry but do not show the object as saved.
- For private documents, request the link on tap, not on list render.
