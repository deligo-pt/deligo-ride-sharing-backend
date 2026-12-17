# Operator Panel: Vehicle Management

For the TVDE Operator and Fleet Manager panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Permissions are listed per endpoint. The Operator owner has all; a Fleet Manager needs the specific
permission.

**Fleet Managers of several Operators** send `X-Operator-Id: <TvdeOperator id>` on every request
in this guide, otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

## 1. List vehicles

### `GET /api/v1/operator/vehicles`

Permission: `VEHICLE_VIEW`.

Query: `status?` (`DRAFT`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `EXPIRED`, `SUSPENDED`,
`DEACTIVATED`), `search?` (plate, VIN, make, model, registration number), `page?`, `limit?`.

The endpoint synchronises vehicle expiry before responding.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicles retrieved successfully",
  "data": [
    {
      "id": "v1...",
      "status": "APPROVED",
      "approvalStatus": "APPROVED",
      "make": "Toyota",
      "brand": "Toyota",
      "model": "Corolla",
      "year": 2022,
      "color": "White",
      "registrationPlate": "AA-12-BB",
      "licensePlate": "AA-12-BB",
      "passengerCapacity": 4,
      "capacity": 4,
      "vehicleCategory": "Sedan",
      "vehicleType": "Sedan",
      "vehicleClass": "COMFORT",
      "photoUrls": [],
      "activeAssignment": null,
      "assignedDriver": null
    }
  ],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

`data` is an **array**, not `{ vehicles: [] }`.

## 2. Create a vehicle

### `POST /api/v1/operator/vehicles`

Permission: `VEHICLE_CREATE`.

Required:

```json
{
  "vehicleClass": "COMFORT",
  "vehicleType": "Sedan",
  "brand": "Toyota",
  "model": "Corolla",
  "year": 2022,
  "color": "White",
  "licensePlate": "AA-12-BB"
}
```

Optional:

```json
{
  "capacity": 4,
  "vin": "WVWZZZ1JZXW000001",
  "registrationNumber": "REG-2026-001",
  "registrationAuthority": "IMT",
  "registrationDate": "2022-01-15T00:00:00Z",
  "registrationExpiryDate": "2030-12-31T00:00:00Z",
  "registrationDocumentKey": "vehicle-documents/<operatorId>/<uuid>.pdf",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-2026-001",
  "insuranceStartDate": "2025-01-01T00:00:00Z",
  "insuranceExpiryDate": "2030-12-31T00:00:00Z",
  "insuranceDocumentKey": "vehicle-documents/<operatorId>/<uuid>.pdf",
  "inspectionType": "PERIODIC",
  "inspectionDate": "2025-01-10T00:00:00Z",
  "inspectionExpiryDate": "2030-12-31T00:00:00Z",
  "inspectionDocumentKey": "vehicle-documents/<operatorId>/<uuid>.pdf",
  "imtRegistrationNumber": "IMT-VEH-001",
  "imtRegistrationDate": "2022-01-15T00:00:00Z",
  "tvdeRegistrationNumber": "TVDE-VEH-001",
  "tvdeRegistrationDate": "2022-01-15T00:00:00Z",
  "tvdeRegistrationExpiryDate": "2030-12-31T00:00:00Z",
  "tvdeRegistrationEvidenceKey": "vehicle-documents/<operatorId>/<uuid>.pdf"
}
```

Rules:

- `vehicleClass`: `ECONOMY`, `COMFORT`, `PREMIUM`.
- `vehicleType`: `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck`.
- `year`: 1990 to next calendar year.
- `licensePlate`: trimmed, uppercased, globally unique, max 20.
- `vin`: optional, 17 characters, letters I/O/Q not allowed, unique.
- `capacity`: positive integer, max 60.
- Dates are ISO UTC.
- The vehicle belongs to the authenticated Operator. Do not send `operatorId` in the body; a Fleet
  Manager of several Operators uses the `X-Operator-Id` header.

The four `...Key` values are `storageKey`s from the private upload (section 6). The old `...Url`
names are `422`. In responses the same values come back under the old names (`registrationDocumentUrl`
and so on): they hold keys, **not links**.

`201` returns the full vehicle detail. The status is always `DRAFT`.

## 3. Detail

### `GET /api/v1/operator/vehicles/:id`

Permission: `VEHICLE_VIEW`. Another Operator's id is `404`.

`200` returns the vehicle plus:

| Field | Meaning |
|---|---|
| `documents` | Every document version |
| `currentDocuments` | One current version per category |
| `history` | Newest first |

## 4. Update vehicle details

### `PATCH /api/v1/operator/vehicles/:id`

Permission: `VEHICLE_UPDATE`. Send any subset of create fields; at least one field.

Status behavior:

| Current status | Result |
|---|---|
| `DRAFT`, `PENDING_REVIEW`, `REJECTED` | Stays in the same status |
| `APPROVED`, `EXPIRED` | Moves to `PENDING_REVIEW` and clears the previous review |
| `SUSPENDED`, `DEACTIVATED` | `400 VEHICLE_INVALID_STATE` |

Every update writes history. `200` returns the detail.

## 5. Photos

### `POST /api/v1/operator/vehicles/:id/photos`

Permission: `VEHICLE_UPDATE`.

```json
{
  "photos": [
    "https://files.example.com/vehicle-photos/front.jpg",
    "https://files.example.com/vehicle-photos/back.jpg"
  ]
}
```

1–5 URLs from `POST /api/v1/upload` with `folder=vehicle-photos`. Duplicates in the array are `422`.
The total cannot exceed 5. Existing approved/expired vehicle moves to `PENDING_REVIEW`.

`200` returns the detail.

## 6. Documents

Vehicle documents are **private**. Upload the file first, then send its `storageKey`. Vehicle photos
are the only public vehicle files.

### 6.0 Upload a document file

`POST /api/v1/operator/vehicles/documents/uploads`

Permission: `VEHICLE_DOCUMENT_MANAGE`. `multipart/form-data` with one field, `file`: JPEG, PNG, WEBP
or PDF, at most 10 MB, and the content must match the type.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document file uploaded successfully",
  "data": {
    "storageKey": "vehicle-documents/<operatorId>/<uuid>.pdf",
    "mimeType": "application/pdf",
    "sizeBytes": 48213
  }
}
```

The key belongs to one Operator: a Fleet Manager of several Operators must send the same
`X-Operator-Id` on the upload and on the call that uses the key. Limited to 30 requests a minute.

| Status | `code` | Cause |
|---|---|---|
| `400` | `INVALID_FILE_CONTENT` | The file content does not match its type |
| `400` | `PRIVATE_FILE_REQUIRED` | A URL, or a key from another Operator, was sent where a key is needed |
| `400` | `PRIVATE_FILE_NOT_FOUND` | The key points to no stored file. Upload again |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Storage is down. Try again later |

### 6.0.1 Open a document file

`GET /api/v1/operator/vehicles/:id/documents/:documentId/download-url`

Permission: `VEHICLE_VIEW`. `200`: `data: { url, expiresAt }`. The link is short-lived: request it on
click, open it unchanged and do not store it. `409 LEGACY_FILE` means an older row whose `fileUrl` is
still a public URL: open that URL. At most 60 links a minute.

### 6.1 Add/replace a document version

`POST /api/v1/operator/vehicles/:id/documents`

Permission: `VEHICLE_DOCUMENT_MANAGE`.

```json
{
  "category": "INSURANCE_CERTIFICATE",
  "documentNumber": "POL-2026-001",
  "storageKey": "vehicle-documents/<operatorId>/<uuid>.pdf",
  "issuedAt": "2026-01-01T00:00:00Z",
  "expiresAt": "2027-01-01T00:00:00Z"
}
```

| Field | Rule |
|---|---|
| `category` | `VEHICLE_REGISTRATION_CERTIFICATE`, `INSURANCE_CERTIFICATE`, `PERIODIC_INSPECTION_CERTIFICATE`, `TVDE_REGISTRATION_EVIDENCE`, `OTHER` |
| `label` | Required when category is `OTHER`; max 120 |
| `documentNumber` | Optional, max 120 |
| `storageKey` | Required, from the upload in 6.0. Sending `fileUrl` is `422` |
| `issuedAt` | Optional ISO date |
| `expiresAt` | Required for registration, insurance and inspection; future; after issue when both sent |

Rules:

- A new version supersedes the old current one (`SUPERSEDED`) and increments `version`.
- The old file/history is kept.
- On `APPROVED` or `EXPIRED`, adding a document moves the vehicle to `PENDING_REVIEW`. Editing details
  or adding photos does the same. The assigned Driver is taken offline until it is approved again, so
  warn before saving.
- Mandatory category with no expiry -> `400 VEHICLE_DOCUMENT_EXPIRY_REQUIRED`.
- Expired mandatory expiry -> `400 VEHICLE_DOCUMENT_EXPIRED`.

`201` returns the full vehicle detail.

### 6.2 List documents

`GET /api/v1/operator/vehicles/:id/documents`

Permission: `VEHICLE_VIEW`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle documents retrieved successfully",
  "data": {
    "documents": [],
    "currentDocuments": []
  }
}
```

Each document has `id`, `vehicleId`, `category`, `label`, `documentNumber`, `fileUrl`, `issuedAt`,
`expiresAt`, `version`, `isCurrent`, `status`, `uploadedById`, `submittedAt`, `reviewedById`,
`reviewedAt`, `rejectionReason`, `isExpired`, `uploadedBy`, `reviewedBy`, `createdAt`, `updatedAt`.
`fileUrl` holds the private storage key, not a link: use the download route in 6.0.1.

`status`: `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`,
`SUPERSEDED`.

## 7. Submit for review

### `POST /api/v1/operator/vehicles/:id/submit`

Permission: `VEHICLE_UPDATE`. No body.

Allowed from `DRAFT`, `REJECTED`, `EXPIRED`.

Submission requires:

- all required vehicle fields;
- registration, insurance and inspection expiry dates in the future;
- current registration, insurance and inspection documents;
- those documents not `REJECTED`, `RESUBMISSION_REQUIRED` or `EXPIRED`;
- current TVDE registration evidence (always required);
- TVDE expiry future when set.

`200` returns the detail with `status: "PENDING_REVIEW"`. History action is `SUBMITTED` or
`RESUBMITTED`.

Errors:

| Status | `code` | Cause |
|---|---|---|
| `400` | `VEHICLE_INCOMPLETE` | Missing fields; `errorSources` entries with `path: "missingFields"` ([format](errors-and-validation.md#reading-the-extra-facts)) |
| `400` | `VEHICLE_DATA_EXPIRED` | Expired mandatory date |
| `400` | `VEHICLE_DOCUMENTS_NOT_READY` | Missing/invalid/expired document |
| `400` | `VEHICLE_INVALID_STATE` | Not submittable status |

## 8. Suspend and deactivate

### `PATCH /api/v1/operator/vehicles/:id/suspend`

Permission: `VEHICLE_SUSPEND`.

```json
{ "reason": "Compliance review" }
```

Only `APPROVED` -> `SUSPENDED`. Reason required, 3–1000. `200`.

### `PATCH /api/v1/operator/vehicles/:id/deactivate`

Permission: `VEHICLE_DEACTIVATE`.

```json
{ "reason": "Retired from fleet" }
```

Allowed from `PENDING_REVIEW`, `APPROVED`, `SUSPENDED`, `EXPIRED`. Result `DEACTIVATED`. `200`.

## 9. Expiry

List/detail requests synchronise expiry. An approved vehicle becomes `EXPIRED` when a current
mandatory document or vehicle date passes. Renew by adding a new document and submitting the vehicle
again. Do not edit dates on an old document version.

## 10. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `VEHICLE_INVALID_STATE` | Edit/submit/action not allowed for status |
| `400` | `VEHICLE_INCOMPLETE` | Missing fields on submit |
| `400` | `VEHICLE_DATA_EXPIRED` | Expired mandatory date |
| `400` | `VEHICLE_DOCUMENTS_NOT_READY` | Missing/invalid/expired document |
| `400` | `VEHICLE_DOCUMENT_EXPIRY_REQUIRED` | Mandatory doc without expiry |
| `400` | `VEHICLE_DOCUMENT_EXPIRED` | Past expiry |
| `403` | `FORBIDDEN` | Missing permission / not approved Operator |
| `404` | `NOT_FOUND` | Vehicle outside Operator |
| `409` | `CONFLICT` | Duplicate plate/VIN |
| `422` | `VALIDATION_ERROR` | Bad field/date/URL |
