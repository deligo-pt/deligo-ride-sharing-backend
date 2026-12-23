# 06 — Vehicles and Vehicle Documents

This folder covers the vehicle lifecycle: registration by an Operator or Fleet Manager, document
versions, submission, Admin review, suspension, expiry and the Driver's read-only vehicle view.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Operator panel: vehicle management](operator-panel.md) | Create/update vehicles, photos, documents, submit |
| [Admin panel: vehicle review](admin-panel.md) | Approve/reject, document review, suspend, reinstate, deactivate |
| [Driver app: my vehicle](driver-app.md) | The read-only current vehicle |
| [Shared: vehicle lifecycle and expiry](shared-vehicle-lifecycle-and-expiry.md) | Statuses, transitions, expiry and eligibility |
| [Shared: vehicle fields and documents](shared-vehicle-fields-and-documents.md) | Field rules, categories and versioning |
| [Errors and validation](errors-and-validation.md) | Domain errors and field mapping |

## 2. Endpoint map

### Operator / Fleet Manager — `/operator/vehicles`

| Method | Path | Permission |
|---|---|---|
| GET | `/api/v1/operator/vehicles` | `VEHICLE_VIEW` |
| POST | `/api/v1/operator/vehicles` | `VEHICLE_CREATE` |
| GET | `/api/v1/operator/vehicles/:id` | `VEHICLE_VIEW` |
| PATCH | `/api/v1/operator/vehicles/:id` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/photos` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/submit` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/documents` | `VEHICLE_DOCUMENT_MANAGE` |
| GET | `/api/v1/operator/vehicles/:id/documents` | `VEHICLE_VIEW` |
| POST | `/api/v1/operator/vehicles/documents/uploads` | `VEHICLE_DOCUMENT_MANAGE` |
| GET | `/api/v1/operator/vehicles/:id/documents/:documentId/download-url` | `VEHICLE_VIEW` |
| PATCH | `/api/v1/operator/vehicles/:id/suspend` | `VEHICLE_SUSPEND` |
| PATCH | `/api/v1/operator/vehicles/:id/deactivate` | `VEHICLE_DEACTIVATE` |

### Admin — `/vehicles`

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/vehicles` | Global list |
| GET | `/api/v1/vehicles/:id` | Detail, documents, history |
| PATCH | `/api/v1/vehicles/:id/review` | Approve/reject vehicle |
| GET | `/api/v1/vehicles/:id/documents/:documentId/download-url?reason=` | Private link to a document file |
| PATCH | `/api/v1/vehicles/:id/documents/:documentId/review` | Review a current document |
| PATCH | `/api/v1/vehicles/:id/suspend` | Suspend an approved vehicle |
| PATCH | `/api/v1/vehicles/:id/deactivate` | Deactivate |
| PATCH | `/api/v1/vehicles/:id/reinstate` | Suspended -> Approved |
| PATCH | `/api/v1/vehicles/:id/reactivate` | Deactivated -> Pending review |

### Driver

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/vehicles/me` | Current `ACTIVE` assignment's vehicle |

Driver vehicle mutation routes are intentionally absent.

## 3. Vehicle statuses

| Status | Meaning |
|---|---|
| `DRAFT` | Being built; editable |
| `PENDING_REVIEW` | Submitted; waiting for Admin |
| `APPROVED` | Valid for assignment/dispatch while compliant |
| `REJECTED` | Refused; editable and resubmittable |
| `EXPIRED` | A mandatory document/date lapsed; editable and resubmittable |
| `SUSPENDED` | Temporarily blocked; only Admin can reinstate |
| `DEACTIVATED` | Retired; Admin can reactivate to `PENDING_REVIEW` |

## 4. Vehicle object

The API returns both stored and Part 7 business names:

| Business name | Stored name |
|---|---|
| `status` | `approvalStatus` |
| `make` | `brand` |
| `registrationPlate` | `licensePlate` |
| `passengerCapacity` | `capacity` |
| `vehicleCategory` | `vehicleType` |

```json
{
  "id": "v1...",
  "tvdeOperatorId": "o9b8...",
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
  "registrationDocumentUrl": "vehicle-documents/o9b8.../5a1c....pdf",
  "registrationExpiryDate": "2030-12-31T00:00:00.000Z",
  "insuranceProvider": "Deligo Seguros",
  "insurancePolicyNumber": "POL-DEV-100001",
  "insuranceStartDate": "2025-01-01T00:00:00.000Z",
  "insuranceDocumentUrl": "vehicle-documents/o9b8.../8b2d....pdf",
  "insuranceExpiryDate": "2030-12-31T00:00:00.000Z",
  "inspectionType": "PERIODIC",
  "inspectionDate": "2025-01-10T00:00:00.000Z",
  "inspectionExpiryDate": "2030-12-31T00:00:00.000Z",
  "inspectionDocumentUrl": "vehicle-documents/o9b8.../c3e9....pdf",
  "imtRegistrationNumber": "IMT-VEH-100001",
  "imtRegistrationDate": "2022-01-15T00:00:00.000Z",
  "tvdeRegistrationNumber": "TVDE-VEH-100001",
  "tvdeRegistrationDate": "2022-01-15T00:00:00.000Z",
  "tvdeRegistrationExpiryDate": "2030-12-31T00:00:00.000Z",
  "tvdeRegistrationEvidenceUrl": "vehicle-documents/o9b8.../f4a0....pdf",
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
    "id": "o9b8...",
    "userId": "u4...",
    "tradingName": "Deligo Urban",
    "status": "APPROVED"
  },
  "assignedDriver": null,
  "activeAssignment": null,
  "createdAt": "2026-12-07T09:00:00.000Z",
  "updatedAt": "2026-12-07T10:10:00.000Z"
}
```

Detail responses add `documents`, `currentDocuments` and `history`.

The `...DocumentUrl`, `tvdeRegistrationEvidenceUrl` and `documents[].fileUrl` fields hold private
storage keys, **not links**, despite their names. You write them as `...Key` / `storageKey` after
uploading to `POST /api/v1/operator/vehicles/documents/uploads`
([Operator guide](operator-panel.md#6-documents)).

## 5. Approval is separate from assignment

An `APPROVED` vehicle is not automatically assigned to a Driver. The Operator must create a
Driver–Vehicle assignment (folder 07). A vehicle can be approved and have no Driver.

## 6. Expiry is computed by the server

Vehicle list/detail requests synchronise expired current documents and vehicle dates before
responding. An `APPROVED` vehicle becomes `EXPIRED` when a mandatory date or current document lapses.
Do not calculate `EXPIRED` on the client.

## 7. Permissions

| Permission | Allows |
|---|---|
| `VEHICLE_VIEW` | List/read |
| `VEHICLE_CREATE` | Create |
| `VEHICLE_UPDATE` | Update/photos/submit |
| `VEHICLE_DOCUMENT_MANAGE` | Add/replace documents |
| `VEHICLE_SUSPEND` | Suspend |
| `VEHICLE_DEACTIVATE` | Deactivate |

The Operator owner implicitly has all. Fleet Managers need the specific permission. Admin routes do
not use Fleet Manager permissions: they need `admin:*` permissions, listed in
[admin-panel.md](admin-panel.md#permissions). The `ADMIN` role alone grants nothing.
