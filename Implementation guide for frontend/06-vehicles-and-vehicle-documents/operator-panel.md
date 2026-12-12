# Operator Panel: Vehicle Management

For the TVDE Operator and Fleet Manager panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Permissions are listed per endpoint. The Operator owner has all; a Fleet Manager needs the specific
permission.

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
  "registrationDocumentUrl": "https://files.example.com/vehicle-documents/registration.pdf",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-2026-001",
  "insuranceStartDate": "2025-01-01T00:00:00Z",
  "insuranceExpiryDate": "2030-12-31T00:00:00Z",
  "insuranceDocumentUrl": "https://files.example.com/vehicle-documents/insurance.pdf",
  "inspectionType": "PERIODIC",
  "inspectionDate": "2025-01-10T00:00:00Z",
  "inspectionExpiryDate": "2030-12-31T00:00:00Z",
  "inspectionDocumentUrl": "https://files.example.com/vehicle-documents/inspection.pdf",
  "imtRegistrationNumber": "IMT-VEH-001",
  "imtRegistrationDate": "2022-01-15T00:00:00Z",
  "tvdeRegistrationNumber": "TVDE-VEH-001",
  "tvdeRegistrationDate": "2022-01-15T00:00:00Z",
  "tvdeRegistrationExpiryDate": "2030-12-31T00:00:00Z",
  "tvdeRegistrationEvidenceUrl": "https://files.example.com/vehicle-documents/tvde.pdf"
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
- The vehicle belongs to the authenticated Operator. Never send `operatorId`.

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

Use `POST /api/v1/upload` with `folder=vehicle-documents`, then save the URL.

### 6.1 Add/replace a document version

`POST /api/v1/operator/vehicles/:id/documents`

Permission: `VEHICLE_DOCUMENT_MANAGE`.

```json
{
  "category": "INSURANCE_CERTIFICATE",
  "documentNumber": "POL-2026-001",
  "fileUrl": "https://files.example.com/vehicle-documents/insurance.pdf",
  "issuedAt": "2026-01-01T00:00:00Z",
  "expiresAt": "2027-01-01T00:00:00Z"
}
```

| Field | Rule |
|---|---|
| `category` | `VEHICLE_REGISTRATION_CERTIFICATE`, `INSURANCE_CERTIFICATE`, `PERIODIC_INSPECTION_CERTIFICATE`, `TVDE_REGISTRATION_EVIDENCE`, `OTHER` |
| `label` | Required when category is `OTHER`; max 120 |
| `documentNumber` | Optional, max 120 |
| `fileUrl` | Required, from `vehicle-documents` |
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
| `400` | `VEHICLE_INCOMPLETE` | Missing fields; `details.missingFields` |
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
