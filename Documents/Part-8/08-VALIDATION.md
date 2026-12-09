# Part 8 — Validation Rules

## 1. Request validation

### Create

| Field | Rule |
|---|---|
| `driverProfileId` | Required UUID |
| `vehicleId` | Required UUID |
| `notes` | Optional, non-empty, max 2000 characters |

### Change

| Field | Rule |
|---|---|
| `driverProfileId` | Optional UUID |
| `vehicleId` | Optional UUID |
| `reason` | Required, 3–1000 characters |
| `notes` | Optional, non-empty, max 2000 characters |

At least one of `driverProfileId` or `vehicleId` is required. Both resolving to the current values
returns `400 ASSIGNMENT_UNCHANGED`.

### Suspend / terminate

`reason` required, 3–1000 characters.

### Reactivate

`note` optional, 3–1000 characters.

### List/history/candidates

`page ≥ 1`, `limit 1–100`, valid enum `status`, UUID filters, `search` max 120 characters.

## 2. Driver validation

- Account exists, role `DRIVER`, status `ACTIVE`, not deleted.
- Profile exists, not deleted.
- `kycStatus = APPROVED` (or the document status is not `SUSPENDED`/blocked).
- `licenseNumber` present.
- IMT/CMTVDE registration number present. If a future market does not require it, set
  `REQUIRE_DRIVER_IMT_REGISTRATION = false` in `assignment.constant.ts`; it then becomes a warning.
- Mandatory documents:
  - versioned records: current `VERIFIED` records for all mandatory types, expiry required for the
    driving licence, no reconciliation flag;
  - legacy rows: `verificationStatus = APPROVED`, all required URLs present and the licence not
    expired.
- Driving licence expiry is in the future.
- Association with the target Operator is exactly `ACTIVE`.
- Operator is `APPROVED`, has an IMT licence number and a future licence expiry.

Group 2 is a licence category. The platform does not store categories separately; the verified
driving licence plus `licenseNumber` is the evidence. CMTVDE/CMT is represented by
`imtDriverRegistrationNumber`; the schema has no CMTVDE expiry column.

## 3. Vehicle validation

- Vehicle belongs to the authenticated Operator.
- `approvalStatus = APPROVED`; `PENDING_REVIEW`, `REJECTED`, `SUSPENDED`, `DEACTIVATED` and
  `EXPIRED` are refused.
- Current mandatory documents are `VERIFIED`:
  - registration certificate;
  - insurance certificate;
  - periodic inspection certificate;
  - TVDE registration evidence when TVDE data is present.
- Each mandatory document has an expiry date in the future.
- Vehicle-level registration, insurance, inspection and applicable TVDE expiry dates are in the
  future.
- No live assignment.

## 4. Conflict validation

A live assignment is `ACTIVE` or `SUSPENDED`.

- A Driver cannot have two live assignments.
- A Vehicle cannot have two live assignments.
- Change and reactivation exclude the assignment being changed/reactivated.
- The partial unique indexes are the final race-safe guard; the service returns a useful `409`
  first.

## 5. Operational validity

`isOperationallyValid` is true only for an `ACTIVE` assignment whose Driver, association, Operator
and Vehicle still pass the same validation engine. Reasons are returned in `invalidityReasons[]`.

## 6. Database checks

- `SUSPENDED` requires `suspendedAt` and `suspensionReason`.
- `TERMINATED`/`REPLACED` require `terminatedAt` and `terminationReason`.
- `previousAssignmentId` cannot equal the row id.
- `previousAssignmentId` is unique.
