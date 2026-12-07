# Vehicle Management

## Navigation

- Module Purpose
- Panels That Use This Module
- Vehicle Statuses
- API Index
- Workflow
- Documents
- Expiry
- Related Modules

Related Documentation: Driver and KYC, File Upload, Fleet Management, Operator Onboarding,
Notifications, Common Workflows, and the full Part 7 package in
[`Documents/Part-7`](../../Documents/Part-7/README.md).

## Module Purpose

Vehicle Management lets a TVDE Operator or an authorised Fleet Manager register and maintain
vehicles. An Administrator verifies the vehicle documents and approves the vehicle. Vehicle approval
is separate from Driver–Vehicle assignment.

Every vehicle belongs to an Operator. A Driver can no longer create, edit or upload vehicle photos.
The Driver has one read-only endpoint: `GET /api/v1/vehicles/me`.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| TVDE Operator | Full vehicle management for its own Operator, subject to the Operator being APPROVED |
| Fleet Manager | Vehicle actions granted by the Operator's `VEHICLE_*` permissions |
| Admin / Super Admin | List all vehicles, verify documents, approve/reject, suspend, deactivate, reinstate, reactivate |
| Driver | Read the vehicle of their ACTIVE assignment only |

## Vehicle Statuses

| Status | Meaning | Dispatchable? |
|---|---|---|
| `DRAFT` | Created but not submitted | No |
| `PENDING_REVIEW` | Submitted and waiting for Admin review | No |
| `APPROVED` | Verified and compliant | Yes |
| `REJECTED` | Declined with a mandatory reason | No |
| `EXPIRED` | A mandatory document/date has lapsed | No |
| `SUSPENDED` | Temporarily withdrawn | No |
| `DEACTIVATED` | Removed from active operations | No |

A vehicle in `APPROVED` or `EXPIRED` returns to `PENDING_REVIEW` after a material edit or document
replacement. `SUSPENDED` and `DEACTIVATED` cannot be edited by the Operator.

## API Index

### Operator / Fleet Manager

| Method | Endpoint | Permission |
|---|---|---|
| GET | `/api/v1/operator/vehicles` | `VEHICLE_VIEW` |
| POST | `/api/v1/operator/vehicles` | `VEHICLE_CREATE` |
| GET | `/api/v1/operator/vehicles/:id` | `VEHICLE_VIEW` |
| PATCH | `/api/v1/operator/vehicles/:id` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/photos` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/submit` | `VEHICLE_UPDATE` |
| POST | `/api/v1/operator/vehicles/:id/documents` | `VEHICLE_DOCUMENT_MANAGE` |
| GET | `/api/v1/operator/vehicles/:id/documents` | `VEHICLE_VIEW` |
| PATCH | `/api/v1/operator/vehicles/:id/suspend` | `VEHICLE_SUSPEND` |
| PATCH | `/api/v1/operator/vehicles/:id/deactivate` | `VEHICLE_DEACTIVATE` |

### Admin

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/vehicles` | Global list; `data` array + pagination `meta` |
| GET | `/api/v1/vehicles/:id` | Detail, documents and history |
| PATCH | `/api/v1/vehicles/:id/review` | Approve or reject |
| PATCH | `/api/v1/vehicles/:id/documents/:documentId/review` | Verify/reject a current document |
| PATCH | `/api/v1/vehicles/:id/suspend` | Suspend |
| PATCH | `/api/v1/vehicles/:id/deactivate` | Deactivate |
| PATCH | `/api/v1/vehicles/:id/reinstate` | `SUSPENDED` → `APPROVED` |
| PATCH | `/api/v1/vehicles/:id/reactivate` | `DEACTIVATED` → `PENDING_REVIEW` |

### Driver

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/vehicles/me` | Read the ACTIVE assigned vehicle |

## Workflow

1. Operator/Fleet Manager creates a vehicle in `DRAFT`.
2. Upload registration, insurance and inspection documents.
3. TVDE evidence is required when TVDE/IMT data is supplied.
4. `POST /operator/vehicles/:id/submit` validates the vehicle and moves it to `PENDING_REVIEW`.
5. Admin reviews documents and marks them `VERIFIED` or `REJECTED`.
6. Rejection of a document requires a reason.
7. Admin approves only when every current mandatory document is `VERIFIED` and unexpired.
8. Rejection of a vehicle requires a reason; the Operator can correct it and resubmit.

## Documents

Document categories:

- `VEHICLE_REGISTRATION_CERTIFICATE`
- `INSURANCE_CERTIFICATE`
- `PERIODIC_INSPECTION_CERTIFICATE`
- `TVDE_REGISTRATION_EVIDENCE`
- `OTHER` (requires `label`)

Replacing a document creates a new version. The previous current version becomes `SUPERSEDED`; its
file and review fields are preserved.

Document statuses:

`SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`,
`SUPERSEDED`.

## Expiry

A daily 02:00 Lisbon sweep and every vehicle read synchronise expiry:

- lapsed documents become `EXPIRED`;
- an approved vehicle becomes `EXPIRED`;
- system history is written;
- the Operator owner and assigned Driver are notified;
- eligibility blocks dispatch.

Renew the document/date and resubmit to return to `PENDING_REVIEW`.

## Response aliases

The API returns both the stored compatibility names and Part 7 names:

| Part 7 | Stored |
|---|---|
| `status` | `approvalStatus` |
| `make` | `brand` |
| `registrationPlate` | `licensePlate` |
| `passengerCapacity` | `capacity` |
| `vehicleCategory` | `vehicleType` |

## Related Modules

- Driver and KYC: eligibility requires an approved, compliant vehicle.
- File Upload: folders `vehicle-documents` and `vehicle-photos`.
- Fleet Management: Driver–Operator associations; vehicle approval is separate.
- Notifications: approval, rejection, suspension, deactivation and expiry messages.
- Ride Management: vehicle type decides which rides a Driver can accept.

## Frontend Notes

- Do not offer Driver vehicle registration, editing or photo upload; those routes are removed.
- Show vehicle management only for an `APPROVED` Operator.
- Treat `GET /vehicles/me` `404` as "no assigned vehicle", not a system error.
- Warn before editing an approved vehicle: it returns to `PENDING_REVIEW`.
- Show document rejection reasons and require a new version.
- Read `GET /drivers/me/eligibility` before offering "Go online".
