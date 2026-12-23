# 14 — Files and Uploads

This folder covers the public upload API used by every portal, the folder model, limits and the
difference between public uploads and private Driver documents.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: avatars](customer-app-avatars.md) | Profile photo upload |
| [Driver and Operator: documents](driver-and-operator-documents.md) | Public document uploads for registration/vehicles |
| [Admin panel: uploads](admin-panel-uploads.md) | Support attachments and review assets |
| [Shared: upload API](shared-upload-api.md) | Endpoints, fields, response |
| [Shared: public vs private files](shared-public-vs-private-files.md) | Which route to use |
| [Errors and troubleshooting](errors-and-troubleshooting.md) | Upload errors and fixes |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/upload` | Authenticated |
| POST | `/api/v1/upload/multiple` | Authenticated |

There is no unauthenticated upload route in the mounted router, despite older docs calling it public.

## 3. Folders

`avatars`, `kyc-documents`, `fleet-documents`, `vehicle-photos`, `vehicle-documents`,
`support-attachments`, `association-contracts`, and the default `general`.

## 4. Limits

- JPEG, PNG, WEBP, PDF
- 10 MB per file
- 10 files per `/upload/multiple` request
- 30 uploads per minute per account

## 5. Public vs private

| Use | Route |
|---|---|
| Avatar, Operator photo, vehicle photo, contract, support attachment | `POST /upload` |
| Driver identity documents | `POST /driver-documents/uploads` (private) |
| Operator company documents and signature | `POST /operator/documents/uploads` (private) |
| Vehicle documents | `POST /operator/vehicles/documents/uploads` (private) |

Public uploads are readable by anyone with the URL. Never put an identity, company or vehicle document
there.
