# Part 7 — API Endpoints

**Status:** Phase 2 (vehicle CRUD and access control). Document, submission, review, suspension and
deactivation endpoints are completed in Phase 3.

All routes are under `/api/v1`. Authentication is a Bearer access token.

---

## 1. Endpoint summary

### Operator / Fleet Manager — mounted at `/operator/vehicles`

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `/` | `VEHICLE_VIEW` | List the Operator's vehicles |
| POST | `/` | `VEHICLE_CREATE` | Create a vehicle in `DRAFT` |
| GET | `/:id` | `VEHICLE_VIEW` | Vehicle detail, documents and history |
| PATCH | `/:id` | `VEHICLE_UPDATE` | Update vehicle details |
| POST | `/:id/photos` | `VEHICLE_UPDATE` | Add up to five vehicle photos |

### Admin — mounted at `/vehicles`

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Global vehicle list with filters and pagination |
| GET | `/:id` | Global vehicle detail, documents and history |
| PATCH | `/:id/review` | Legacy-compatible approve/reject/suspend route |

### Driver — mounted at `/vehicles`

| Method | Path | Purpose |
|---|---|---|
| GET | `/me` | Read-only current vehicle |

Driver vehicle creation, update and photo routes have been removed in Part 7.

---

## 2. Vehicle object

The API returns the existing storage names and the Part 7 business names:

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
  "status": "DRAFT",
  "approvalStatus": "DRAFT",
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
  "registrationNumber": "REG-100001",
  "registrationAuthority": "IMT",
  "registrationDate": "2022-01-15T00:00:00.000Z",
  "registrationDocumentUrl": "http://…/vehicle-documents/registration.pdf",
  "registrationExpiryDate": "2030-12-31T00:00:00.000Z",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-100001",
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
  "rejectionReason": null,
  "suspensionReason": null,
  "deactivationReason": null,
  "submittedAt": null,
  "reviewedAt": null,
  "approvedAt": null,
  "suspendedAt": null,
  "deactivatedAt": null,
  "expiredAt": null,
  "operator": {
    "id": "o9b8…",
    "tradingName": "Deligo Urban",
    "status": "APPROVED"
  },
  "assignedDriver": null,
  "activeAssignment": null,
  "createdAt": "2026-12-07T10:00:00.000Z",
  "updatedAt": "2026-12-07T10:00:00.000Z"
}
```

Detail responses add `documents`, `currentDocuments` and `history`.

---

## 3. Create a vehicle

`POST /operator/vehicles` — `TVDE_OPERATOR` or `FLEET_MANAGER` with `VEHICLE_CREATE`.

```json
{
  "vehicleClass": "ECONOMY",
  "vehicleType": "Sedan",
  "brand": "Toyota",
  "model": "Corolla",
  "year": 2022,
  "color": "White",
  "licensePlate": "AA-12-BB",
  "capacity": 4,
  "vin": "WVWZZZ1JZXW000001",
  "registrationNumber": "REG-100001",
  "registrationAuthority": "IMT",
  "registrationDate": "2022-01-15T00:00:00Z",
  "registrationExpiryDate": "2030-12-31T00:00:00Z",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-100001",
  "insuranceStartDate": "2025-01-01T00:00:00Z",
  "insuranceExpiryDate": "2030-12-31T00:00:00Z",
  "inspectionType": "PERIODIC",
  "inspectionDate": "2025-01-10T00:00:00Z",
  "inspectionExpiryDate": "2030-12-31T00:00:00Z"
}
```

Required: `vehicleClass`, `vehicleType`, `brand`, `model`, `year`, `color`, `licensePlate`.

The vehicle always starts in `DRAFT`. `licensePlate` is globally unique. `vin` is unique when
provided.

Success: `201 Created`. The response is the vehicle object above.

Errors:

| Status | Code | When |
|---|---|---|
| 400 | `VEHICLE_INVALID_STATE` | The vehicle cannot be edited in its current status |
| 403 | `FORBIDDEN` | No active membership, missing permission, or Operator not approved |
| 404 | `NOT_FOUND` | No Operator profile |
| 409 | `CONFLICT` | Plate or VIN already registered |
| 422 | `VALIDATION_ERROR` | Invalid enum, date, VIN, URL or field |

---

## 4. List Operator vehicles

`GET /operator/vehicles`

Query:

- `status` — any `VehicleApprovalStatus`
- `search` — plate, VIN, make, model or registration number
- `page` — default 1
- `limit` — default 20, maximum 100

`data` is an array of vehicle summaries. `meta` contains
`{ page, limit, total, totalPage }`.

The list is scoped to the authenticated Operator. Another Operator is not expressible.

---

## 5. Get vehicle detail

`GET /operator/vehicles/:id`

Returns the vehicle with:

- `documents` — every document version
- `currentDocuments` — the current version per category
- `history` — newest first

Another Operator's vehicle returns `404`.

`GET /vehicles/:id` is the Admin equivalent and returns the same detail shape for any vehicle.

---

## 6. Update a vehicle

`PATCH /operator/vehicles/:id`

Accepts any subset of the create fields. At least one field is required.

Editing an `APPROVED` or `EXPIRED` vehicle returns it to `PENDING_REVIEW`, clears the review state,
and writes a history row. `SUSPENDED` and `DEACTIVATED` vehicles cannot be edited.

---

## 7. Add vehicle photos

`POST /operator/vehicles/:id/photos`

```json
{
  "photos": [
    "http://localhost:9001/deligo-ride-sharing/vehicle-photos/front.jpg"
  ]
}
```

- 1–5 URLs, each from the `vehicle-photos` folder.
- Duplicates are ignored.
- The total saved photos cannot exceed 5.
- Editing an approved vehicle returns it to `PENDING_REVIEW`.

---

## 8. Admin list

`GET /vehicles`

Query: `status?`, `search?`, `operatorId?`, `page?`, `limit?`.

`data` remains an array for compatibility; pagination is in `meta`.

---

## 9. Legacy admin review route

`PATCH /vehicles/:id/review`

This route remains available while the document-aware Phase 3 review workflow is being completed.
Its body is:

```json
{
  "approvalStatus": "APPROVED"
}
```

`adminNote` is required for `REJECTED` and `SUSPENDED`.

Phase 3 replaces this with the complete `decision`/document verification flow while keeping the
legacy field as an alias.
