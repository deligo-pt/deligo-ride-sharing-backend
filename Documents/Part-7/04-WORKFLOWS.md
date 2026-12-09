# Part 7 — Workflows and Lifecycle

**Status:** Phase 4 (including expiry)

---

## 1. Status lifecycle

```text
DRAFT
  │ submit
  ▼
PENDING_REVIEW ──approve──▶ APPROVED ──suspend──▶ SUSPENDED
  │                            │                      │
  │ reject                     │ deactivate          │ deactivate
  ▼                            ▼                      ▼
REJECTED                    DEACTIVATED ◀────────────┘
  │                            │
  │ edit + submit              │ admin reactivate
  ▼                            ▼
PENDING_REVIEW              PENDING_REVIEW

APPROVED ──mandatory document/date lapses──▶ EXPIRED
EXPIRED ──renew + submit──▶ PENDING_REVIEW
SUSPENDED ──admin reinstate──▶ APPROVED
```

### Status table

| Status | Meaning | Can edit? | Dispatchable? |
|---|---|---|---|
| `DRAFT` | Created, not submitted | Yes | No |
| `PENDING_REVIEW` | Waiting for Admin | Yes | No |
| `APPROVED` | Verified and usable | Yes — edits return to review | Yes, if compliant |
| `REJECTED` | Declined with reason | Yes | No |
| `EXPIRED` | A mandatory document/date lapsed | Yes — renew and resubmit | No |
| `SUSPENDED` | Temporarily withdrawn | No | No |
| `DEACTIVATED` | Removed from service | No | No |

---

## 2. Registration flow

1. The Operator owner or an authorised Fleet Manager opens vehicle management.
2. The API resolves the Operator from the authenticated owner/membership.
3. The Operator must be `APPROVED`.
4. The Fleet Manager must have `VEHICLE_CREATE`.
5. `POST /operator/vehicles` creates a `DRAFT`.
6. The user edits the vehicle and uploads documents.
7. `POST /operator/vehicles/:id/submit` validates everything and moves to `PENDING_REVIEW`.
8. An Admin reviews the documents.
9. The Admin approves or rejects the vehicle.
10. Rejection stores a mandatory reason and the user can correct and resubmit.

---

## 3. Submission validation

The vehicle cannot enter `PENDING_REVIEW` unless:

- it belongs to an Operator;
- registration number, authority, date and expiry are present;
- insurance provider, policy number, start date and expiry are present;
- inspection type, date and expiry are present;
- the registration, insurance and inspection expiries are in the future;
- current registration, insurance and inspection documents exist;
- none of those current documents is `REJECTED`, `RESUBMISSION_REQUIRED` or `EXPIRED`;
- if any TVDE/IMT data is present, a current `TVDE_REGISTRATION_EVIDENCE` exists;
- the TVDE expiry, if set, is in the future.

Failure returns a domain `400` with the list of missing/invalid fields or documents.

---

## 4. Document workflow

### Upload/replacement

1. The user uploads the file through `POST /upload` with folder `vehicle-documents`.
2. The returned URL is sent to `POST /operator/vehicles/:id/documents`.
3. The first version is `version: 1`, `isCurrent: true`, `status: SUBMITTED`.
4. A replacement marks the previous current row `SUPERSEDED` and creates `version + 1`.
5. The old file, metadata, reviewer and rejection reason are preserved.
6. Replacing a document on an approved/expired vehicle returns it to `PENDING_REVIEW`.

### Document verification

| Action | New status | Reason |
|---|---|---|
| Start review | `UNDER_REVIEW` | Not required |
| Accept | `VERIFIED` | Not required |
| Reject | `REJECTED` | Mandatory |
| Request a new version | `RESUBMISSION_REQUIRED` | Mandatory |
| Replace | old `SUPERSEDED`, new `SUBMITTED` | Not required |
| Lapse | `EXPIRED` | System |

Only Admin can verify or reject. The vehicle status does not change on document approval; the
vehicle review is separate.

---

## 5. Vehicle approval

Approval requires:

- vehicle status `PENDING_REVIEW`;
- approved Operator;
- complete and valid vehicle data;
- every current mandatory document `VERIFIED` and not expired;
- TVDE evidence `VERIFIED` when applicable.

If a document is still `SUBMITTED`, `UNDER_REVIEW`, `REJECTED`, `RESUBMISSION_REQUIRED` or
`EXPIRED`, approval returns `VEHICLE_NOT_COMPLIANT`.

Approval does not assign the vehicle to a Driver. Assignment remains a separate module.

---

## 6. Rejection and resubmission

1. Admin rejects with a mandatory reason.
2. Status becomes `REJECTED`.
3. The reason is stored in `rejectionReason` and `adminNote`.
4. The Operator/Fleet Manager edits fields or replaces documents.
5. `POST /operator/vehicles/:id/submit` clears the rejection, timestamps submission and returns to
   `PENDING_REVIEW`.
6. History records `REJECTED` and `RESUBMITTED`.

---

## 7. Suspension

- Allowed only from `APPROVED`.
- Operator/Fleet Manager needs `VEHICLE_SUSPEND`; Admin can always suspend.
- Reason is mandatory.
- `previousStatus` becomes `APPROVED`.
- `DriverVehicleAssignment` is never terminated by suspension.
- Eligibility blocks new dispatch while suspended.

---

## 8. Reinstatement

- Admin only.
- Only `SUSPENDED` → `APPROVED`.
- The Operator must still be approved.
- Vehicle data and mandatory documents must still be complete, verified and unexpired.
- A failed check keeps the vehicle suspended.

---

## 9. Deactivation

- Operator/Fleet Manager needs `VEHICLE_DEACTIVATE`; Admin can always deactivate.
- Reason is mandatory.
- Allowed from `PENDING_REVIEW`, `APPROVED`, `SUSPENDED` and `EXPIRED`.
- The record and history remain.
- The active Driver assignment is not deleted or terminated.
- Eligibility blocks new dispatch.

---

## 10. Reactivation

- Admin only.
- Only `DEACTIVATED` → `PENDING_REVIEW`.
- Reactivation is not approval: the vehicle must pass review again.
- History records `REACTIVATED`.

---

## 11. Expiry handling

Expiry is checked for:

| Source | Affected status |
|---|---|
| Current registration certificate expiry | Document `EXPIRED`, vehicle `EXPIRED` |
| Current insurance certificate expiry | Document `EXPIRED`, vehicle `EXPIRED` |
| Current periodic inspection certificate expiry | Document `EXPIRED`, vehicle `EXPIRED` |
| Current TVDE evidence expiry, when present | Document `EXPIRED`, vehicle `EXPIRED` |
| `registrationExpiryDate` | Vehicle `EXPIRED` |
| `insuranceExpiryDate` | Vehicle `EXPIRED` |
| `inspectionExpiryDate` | Vehicle `EXPIRED` |
| `tvdeRegistrationExpiryDate` when TVDE data is present | Vehicle `EXPIRED` |

Flow:

1. On-read synchronisation runs before vehicle list/detail responses.
2. The daily 02:00 Lisbon sweep handles vehicles that were not read.
3. Lapsed current documents become `EXPIRED`.
4. An `APPROVED` vehicle with any lapsed mandatory document/date becomes `EXPIRED`.
5. History is written with actor role `SYSTEM`.
6. The Operator owner and assigned Driver are notified.
7. Eligibility blocks new dispatch.
8. The Operator renews the document/date and resubmits; the vehicle returns to `PENDING_REVIEW`.

An expired vehicle is never deleted or unassigned. `DriverVehicleAssignment` remains intact.

---

## 12. Assignment separation

- `DriverVehicleAssignment` is not modified by any Part 7 action.
- An approved vehicle does not automatically become assigned.
- Suspending/deactivating a vehicle does not end the assignment record.
- Only approved and compliant vehicles are eligible for future assignment and dispatch.
