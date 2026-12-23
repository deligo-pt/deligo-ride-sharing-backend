# Shared: Vehicle Fields and Documents

## 1. Create/update field rules

| Field | Required at create | Rule |
|---|---|---|
| `vehicleClass` | Yes | `ECONOMY`, `COMFORT`, `PREMIUM` |
| `vehicleType` | Yes | `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck` |
| `brand` | Yes | 1–80 characters |
| `model` | Yes | 1–80 characters |
| `year` | Yes | Integer 1990 to next calendar year |
| `color` | Yes | 1–40 characters |
| `licensePlate` | Yes | 1–20, trimmed/uppercased, globally unique |
| `capacity` | No | Positive integer, max 60 |
| `vin` | No | 17 characters; I/O/Q forbidden; unique |
| `registrationNumber` | No at create | Max 80; required at submit |
| `registrationAuthority` | No at create | Max 120; required at submit |
| `registrationDate` | No at create | ISO; required at submit |
| `registrationExpiryDate` | No at create | ISO; future; required at submit |
| `registrationDocumentKey` | No | Private `storageKey`; returned as `registrationDocumentUrl` |
| `insuranceProvider` | No at create | Max 120; required at submit |
| `insurancePolicyNumber` | No at create | Max 120; required at submit |
| `insuranceStartDate` | No at create | ISO; required at submit |
| `insuranceExpiryDate` | No at create | ISO; future; required at submit |
| `insuranceDocumentKey` | No | Private `storageKey`; returned as `insuranceDocumentUrl` |
| `inspectionType` | No at create | `PERIODIC`, `EXTRAORDINARY`, `INITIAL`, `OTHER`; required at submit |
| `inspectionDate` | No at create | ISO; required at submit |
| `inspectionExpiryDate` | No at create | ISO; future; required at submit |
| `inspectionDocumentKey` | No | Private `storageKey`; returned as `inspectionDocumentUrl` |
| `imtRegistrationNumber` | No | Max 80 |
| `imtRegistrationDate` | No | ISO |
| `tvdeRegistrationNumber` | No | Max 80 |
| `tvdeRegistrationDate` | No | ISO |
| `tvdeRegistrationExpiryDate` | No | ISO; future if set |
| `tvdeRegistrationEvidenceKey` | No | Private `storageKey`; returned as `tvdeRegistrationEvidenceUrl` |

Every date pair must be ordered: expiry after start/issue.

## 2. Document categories

| Category | Mandatory? | Expiry |
|---|---|---|
| `VEHICLE_REGISTRATION_CERTIFICATE` | Yes | Required, future |
| `INSURANCE_CERTIFICATE` | Yes | Required, future |
| `PERIODIC_INSPECTION_CERTIFICATE` | Yes | Required, future |
| `TVDE_REGISTRATION_EVIDENCE` | Yes | Required, future |
| `OTHER` | No | Optional; `label` required |

TVDE registration evidence is mandatory for every Vehicle: without it a Vehicle cannot be submitted,
approved or assigned, and its Driver is not eligible. Its `expiresAt` is copied to
`tvdeRegistrationExpiryDate`, which must be set for the Vehicle to be assigned. This also applies to
Vehicles approved earlier without it.

## 3. Document versioning

- A new version of a category marks the previous current row `SUPERSEDED` and `isCurrent: false`.
- The new row is `SUBMITTED`, `isCurrent: true`, with `version` incremented.
- The old file and review fields are kept.
- A new version does not inherit the old review status.
- Current document status must be `VERIFIED` for approval.

## 4. Document response

```json
{
  "id": "doc1...",
  "vehicleId": "v1...",
  "category": "INSURANCE_CERTIFICATE",
  "label": null,
  "documentNumber": "POL-2026-001",
  "fileUrl": "vehicle-documents/o9b8.../8b2d....pdf",
  "issuedAt": "2026-01-01T00:00:00.000Z",
  "expiresAt": "2027-01-01T00:00:00.000Z",
  "version": 1,
  "isCurrent": true,
  "status": "VERIFIED",
  "uploadedById": "u2...",
  "submittedAt": "2026-12-10T09:00:00.000Z",
  "reviewedById": "u6...",
  "reviewedAt": "2026-12-10T10:00:00.000Z",
  "rejectionReason": null,
  "isExpired": false,
  "uploadedBy": { "id": "u2..." },
  "reviewedBy": { "id": "u6..." },
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T10:00:00.000Z"
}
```

`fileUrl` is a private storage key, not a link. Open it through the download route:
[Operator](operator-panel.md#601-open-a-document-file), [Admin](admin-panel.md#2-detail).

## 5. Photo rules

- 1–5 URLs from `POST /upload` with `folder=vehicle-photos`.
- Duplicates are rejected by validation.
- The total is capped at 5.
- Editing an approved/expired vehicle sends it back to `PENDING_REVIEW`.

## 6. UI grouping

Show the vehicle card with:

1. identity: plate, make/model, year, color, class/type;
2. assignment: assigned Driver/active assignment;
3. compliance: registration, insurance, inspection, TVDE;
4. documents: current + history;
5. status/history.

Do not show editable controls when the vehicle is `SUSPENDED` or `DEACTIVATED`.
