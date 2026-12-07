# Part 7 — API Endpoints

**Status:** Phase 3 (complete vehicle lifecycle, documents and review)

All routes are under `/api/v1`. Authentication is a Bearer access token. Responses use the platform
envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "...",
  "data": {},
  "meta": { "page": 1, "limit": 20, "total": 3, "totalPage": 1 }
}
```

`meta` is present on paginated lists.

---

## 1. Endpoint summary

### Operator / Fleet Manager — `/operator/vehicles`

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `/` | `VEHICLE_VIEW` | List the Operator's vehicles |
| POST | `/` | `VEHICLE_CREATE` | Create a vehicle in `DRAFT` |
| GET | `/:id` | `VEHICLE_VIEW` | Detail, documents and history |
| PATCH | `/:id` | `VEHICLE_UPDATE` | Update vehicle details |
| POST | `/:id/photos` | `VEHICLE_UPDATE` | Add up to five photos |
| POST | `/:id/submit` | `VEHICLE_UPDATE` | Submit/resubmit for review |
| POST | `/:id/documents` | `VEHICLE_DOCUMENT_MANAGE` | Add/replace a document version |
| GET | `/:id/documents` | `VEHICLE_VIEW` | Document versions and current documents |
| PATCH | `/:id/suspend` | `VEHICLE_SUSPEND` | Suspend an approved vehicle |
| PATCH | `/:id/deactivate` | `VEHICLE_DEACTIVATE` | Deactivate a vehicle |

### Admin — `/vehicles`

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Global list, filter and pagination |
| GET | `/:id` | Global detail, documents and history |
| PATCH | `/:id/review` | Approve or reject a vehicle |
| PATCH | `/:id/documents/:documentId/review` | Verify/reject a current document |
| PATCH | `/:id/suspend` | Suspend a vehicle |
| PATCH | `/:id/deactivate` | Deactivate a vehicle |
| PATCH | `/:id/reinstate` | Reinstate `SUSPENDED` → `APPROVED` after compliance checks |
| PATCH | `/:id/reactivate` | Reactivate `DEACTIVATED` → `PENDING_REVIEW` |

### Driver

| Method | Path | Purpose |
|---|---|---|
| GET | `/me` | Read-only current vehicle |

Driver vehicle mutation routes are removed.

---

## 2. Vehicle object and aliases

The API returns the stored compatibility names and the Part 7 business names:

| Part 7 name | Stored/legacy name |
|---|---|
| `status` | `approvalStatus` |
| `make` | `brand` |
| `registrationPlate` | `licensePlate` |
| `passengerCapacity` | `capacity` |
| `vehicleCategory` | `vehicleType` |

Both names are returned.

```json
{
  "id": "f3d9…",
  "tvdeOperatorId": "o9b8…",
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
  "vin": "WVWZZZ1JZXW000001",
  "registrationNumber": "REG-DEV-100001",
  "registrationAuthority": "IMT",
  "registrationDate": "2022-01-15T00:00:00.000Z",
  "registrationDocumentUrl": "http://…/vehicle-documents/registration.pdf",
  "registrationExpiryDate": "2030-12-31T00:00:00.000Z",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-DEV-100001",
  "insuranceStartDate": "2025-01-01T00:00:00.000Z",
  "insuranceDocumentUrl": "http://…/vehicle-documents/insurance.pdf",
  "insuranceExpiryDate": "2030-12-31T00:00:00.000Z",
  "inspectionType": "PERIODIC",
  "inspectionDate": "2025-01-10T00:00:00.000Z",
  "inspectionExpiryDate": "2030-12-31T00:00:00.000Z",
  "inspectionDocumentUrl": "http://…/vehicle-documents/inspection.pdf",
  "imtRegistrationNumber": "IMT-VEH-100001",
  "imtRegistrationDate": "2022-01-15T00:00:00.000Z",
  "tvdeRegistrationNumber": "TVDE-VEH-100001",
  "tvdeRegistrationDate": "2022-01-15T00:00:00.000Z",
  "tvdeRegistrationExpiryDate": "2030-12-31T00:00:00.000Z",
  "tvdeRegistrationEvidenceUrl": "http://…/vehicle-documents/tvde.pdf",
  "photoUrls": [],
  "previousStatus": null,
  "adminNote": null,
  "rejectionReason": null,
  "suspensionReason": null,
  "deactivationReason": null,
  "submittedAt": "2026-12-07T10:00:00.000Z",
  "reviewedAt": "2026-12-07T10:10:00.000Z",
  "approvedAt": "2026-12-07T10:10:00.000Z",
  "suspendedAt": null,
  "deactivatedAt": null,
  "expiredAt": null,
  "operator": {
    "id": "o9b8…",
    "userId": "u4…",
    "tradingName": "Deligo Urban",
    "status": "APPROVED"
  },
  "assignedDriver": null,
  "activeAssignment": null,
  "createdAt": "2026-12-07T09:00:00.000Z",
  "updatedAt": "2026-12-07T10:10:00.000Z"
}
```

Detail responses add:

- `documents` — every document version
- `currentDocuments` — one current version per category
- `history` — newest first

### Document object

```json
{
  "id": "v1…",
  "vehicleId": "f3d9…",
  "category": "INSURANCE_CERTIFICATE",
  "label": null,
  "documentNumber": "POL-DEV-100001",
  "fileUrl": "http://…/vehicle-documents/insurance.pdf",
  "issuedAt": "2025-01-01T00:00:00.000Z",
  "expiresAt": "2030-12-31T00:00:00.000Z",
  "version": 1,
  "isCurrent": true,
  "status": "VERIFIED",
  "uploadedById": "u2…",
  "submittedAt": "2026-12-07T09:00:00.000Z",
  "reviewedById": "u6…",
  "reviewedAt": "2026-12-07T10:00:00.000Z",
  "rejectionReason": null,
  "isExpired": false,
  "uploadedBy": { "id": "u2…" },
  "reviewedBy": { "id": "u6…" },
  "createdAt": "2026-12-07T09:00:00.000Z",
  "updatedAt": "2026-12-07T10:00:00.000Z"
}
```

---

## 3. Create a vehicle

`POST /operator/vehicles` — `TVDE_OPERATOR` or `FLEET_MANAGER` with `VEHICLE_CREATE`.

Required: `vehicleClass`, `vehicleType`, `brand`, `model`, `year`, `color`, `licensePlate`.

Optional: `capacity`, `vin`, registration, insurance, inspection and TVDE/IMT fields.

The vehicle always starts in `DRAFT`. `licensePlate` is globally unique. `vin` is unique when
provided.

Success: `201 Created`.

---

## 4. List Operator vehicles

`GET /operator/vehicles`

Query: `status?`, `search?`, `page?`, `limit?`.

`search` matches plate, VIN, make, model or registration number. `data` is an array; `meta` contains
pagination.

The result is scoped to the authenticated Operator.

---

## 5. Get vehicle detail

`GET /operator/vehicles/:id`

`GET /vehicles/:id` is the Admin equivalent.

Returns the vehicle, all document versions, current documents and history. Another Operator's
vehicle returns `404`.

---

## 6. Update a vehicle

`PATCH /operator/vehicles/:id`

Accepts any subset of the create fields. At least one field is required.

- `DRAFT`, `PENDING_REVIEW` and `REJECTED` stay in their current status.
- `APPROVED` and `EXPIRED` move back to `PENDING_REVIEW`.
- `SUSPENDED` and `DEACTIVATED` cannot be edited.

Every update creates a `UPDATED` history row.

---

## 7. Add photos

`POST /operator/vehicles/:id/photos`

```json
{ "photos": ["http://…/vehicle-photos/front.jpg"] }
```

1–5 URLs from the `vehicle-photos` folder. Duplicates are ignored. Total cannot exceed 5.
Editing an approved/expired vehicle returns it to `PENDING_REVIEW`.

---

## 8. Submit for review

`POST /operator/vehicles/:id/submit`

Allowed from `DRAFT`, `REJECTED` and `EXPIRED`.

Submission validates:

- all required vehicle fields;
- registration, insurance and inspection expiry dates in the future;
- current registration, insurance and inspection documents exist;
- current mandatory documents are not `REJECTED`, `RESUBMISSION_REQUIRED` or `EXPIRED`;
- TVDE evidence exists when TVDE/IMT data is supplied;
- TVDE expiry is in the future when set.

Success: status becomes `PENDING_REVIEW`. History action is `SUBMITTED` or `RESUBMITTED`.

Errors:

| Status | Code | When |
|---|---|---|
| 400 | `VEHICLE_INCOMPLETE` | Required vehicle fields are missing |
| 400 | `VEHICLE_DATA_EXPIRED` | A mandatory vehicle/TVDE date has expired |
| 400 | `VEHICLE_DOCUMENTS_NOT_READY` | A document is missing, rejected or expired |
| 400 | `VEHICLE_INVALID_STATE` | The vehicle is not in a submittable status |

---

## 9. Add or replace a document

`POST /operator/vehicles/:id/documents`

```json
{
  "category": "INSURANCE_CERTIFICATE",
  "documentNumber": "POL-2026-001",
  "fileUrl": "http://localhost:9001/deligo-ride-sharing/vehicle-documents/insurance.pdf",
  "issuedAt": "2026-01-01T00:00:00Z",
  "expiresAt": "2027-01-01T00:00:00Z"
}
```

Categories:

`VEHICLE_REGISTRATION_CERTIFICATE`, `INSURANCE_CERTIFICATE`,
`PERIODIC_INSPECTION_CERTIFICATE`, `TVDE_REGISTRATION_EVIDENCE`, `OTHER`

Rules:

- `label` is required for `OTHER`.
- Registration, insurance and inspection documents require a future `expiresAt`.
- `expiresAt` must be after `issuedAt` when both are sent.
- Adding a new version of an existing category:
  - marks the old current row `SUPERSEDED` and `isCurrent = false`;
  - creates the next `version`;
  - keeps the old file and its review fields;
  - writes a `DOCUMENT_REPLACED` history row for the old row and `DOCUMENT_ADDED` for the new row.
- On `APPROVED` or `EXPIRED`, document replacement returns the vehicle to `PENDING_REVIEW`.

Success: `201 Created` with the full vehicle detail.

---

## 10. List vehicle documents

`GET /operator/vehicles/:id/documents`

Returns `documents` (all versions) and `currentDocuments` (one per category).

---

## 11. Review a document

`PATCH /vehicles/:id/documents/:documentId/review`

Admin only.

```json
{
  "status": "REJECTED",
  "reason": "The policy number is unreadable"
}
```

Allowed statuses:

- `UNDER_REVIEW`
- `VERIFIED`
- `REJECTED`
- `RESUBMISSION_REQUIRED`

`reason` is mandatory for `REJECTED` and `RESUBMISSION_REQUIRED`.

The document must be current, and the vehicle must be `PENDING_REVIEW`. The vehicle status does not
change automatically; the Admin approves or rejects the vehicle separately.

Success returns the updated document and `vehicleStatus`.

---

## 12. Review a vehicle

`PATCH /vehicles/:id/review`

Admin only. The vehicle must be `PENDING_REVIEW`.

```json
{
  "decision": "APPROVED"
}
```

The legacy `approvalStatus` field is still accepted as an alias. `reason` is the Part 7 field;
`adminNote` remains a legacy alias.

### Approve

Requirements:

- the Operator is `APPROVED`;
- required vehicle fields and dates are complete and valid;
- every current mandatory document is `VERIFIED` and not expired;
- TVDE evidence is verified when TVDE/IMT data is supplied.

Result: `APPROVED`.

### Reject

```json
{
  "decision": "REJECTED",
  "reason": "The insurance certificate does not match the plate"
}
```

A reason is mandatory. Result: `REJECTED`; the reason is stored in `rejectionReason` and
`adminNote`.

Both decisions write history, notify the Operator owner and notify the currently assigned Driver.

---

## 13. Suspend a vehicle

`PATCH /operator/vehicles/:id/suspend` — permission `VEHICLE_SUSPEND`

`PATCH /vehicles/:id/suspend` — Admin

```json
{ "reason": "Compliance review" }
```

Only `APPROVED` → `SUSPENDED`. The previous status is stored. History action: `SUSPENDED`.

---

## 14. Deactivate a vehicle

`PATCH /operator/vehicles/:id/deactivate` — permission `VEHICLE_DEACTIVATE`

`PATCH /vehicles/:id/deactivate` — Admin

```json
{ "reason": "Retired from fleet" }
```

Allowed from `PENDING_REVIEW`, `APPROVED`, `SUSPENDED` and `EXPIRED`. Result: `DEACTIVATED`.
History action: `DEACTIVATED`.

---

## 15. Reinstate a suspended vehicle

`PATCH /vehicles/:id/reinstate` — Admin only.

```json
{ "note": "Compliance issue resolved" }
```

Only `SUSPENDED` → `APPROVED`. The Operator must be approved and mandatory documents must still be
verified and valid. History action: `REINSTATED`.

---

## 16. Reactivate a deactivated vehicle

`PATCH /vehicles/:id/reactivate` — Admin only.

```json
{ "note": "Vehicle returning to service" }
```

Only `DEACTIVATED` → `PENDING_REVIEW`. The vehicle must pass review again. History action:
`REACTIVATED`.

---

## 17. Admin list

`GET /vehicles`

Query: `status?`, `search?`, `operatorId?`, `page?`, `limit?`.

`data` remains an array for compatibility; pagination is in `meta`.
