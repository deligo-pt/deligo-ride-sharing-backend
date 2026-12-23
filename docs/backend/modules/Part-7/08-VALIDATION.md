# Part 7 — Validation Rules

**Status:** Phase 3

---

## 1. Vehicle identity

| Field | Rule |
|---|---|
| `vehicleClass` | Required enum: `ECONOMY`, `COMFORT`, `PREMIUM` |
| `vehicleType` | Required enum: `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck` |
| `brand` / `make` | Required, 1–80 characters |
| `model` | Required, 1–80 characters |
| `year` | Integer, 1990 to next calendar year |
| `color` | Required, 1–40 characters |
| `licensePlate` / `registrationPlate` | Required, trimmed, uppercased, globally unique, maximum 20 characters |
| `capacity` / `passengerCapacity` | Optional positive integer, maximum 60 |
| `vin` | Optional; exactly 17 characters; letters I, O and Q not allowed; uppercased; unique |

---

## 2. Registration fields

| Field | Rule |
|---|---|
| `registrationNumber` | Optional at create, required at submission, maximum 80 characters |
| `registrationAuthority` | Optional at create, required at submission, maximum 120 characters |
| `registrationDate` | Optional at create, required at submission, valid ISO 8601 |
| `registrationExpiryDate` | Optional at create, required at submission, future, after `registrationDate` |
| `registrationDocumentUrl` | Legacy/denormalised summary; must come from `vehicle-documents` |

Registration certificate document rules:

- category `VEHICLE_REGISTRATION_CERTIFICATE`;
- `expiresAt` is required when uploaded;
- `expiresAt` must be after `issuedAt` when both are supplied;
- `expiresAt` must be in the future.

---

## 3. Insurance fields

| Field | Rule |
|---|---|
| `insuranceProvider` | Optional at create, required at submission, maximum 120 characters |
| `insurancePolicyNumber` | Optional at create, required at submission, maximum 120 characters |
| `insuranceStartDate` | Optional at create, required at submission, valid ISO 8601 |
| `insuranceExpiryDate` | Optional at create, required at submission, future, after start |
| `insuranceDocumentUrl` | Legacy/denormalised summary; `vehicle-documents` only |

Insurance document rules: same mandatory expiry rules as registration.

---

## 4. Inspection fields

| Field | Rule |
|---|---|
| `inspectionType` | Optional at create; one of `PERIODIC`, `EXTRAORDINARY`, `INITIAL`, `OTHER`; required at submission |
| `inspectionDate` | Optional at create, required at submission |
| `inspectionExpiryDate` | Optional at create, required at submission, future, after inspection date |
| `inspectionDocumentUrl` | Denormalised summary; `vehicle-documents` only |

Periodic inspection certificate document rules: same mandatory expiry rules.

---

## 5. TVDE / IMT fields

All are optional because the requirement says “where applicable”.

If any of the following is supplied, the vehicle is treated as having TVDE registration data and a
current `TVDE_REGISTRATION_EVIDENCE` document becomes mandatory at submission:

- `imtRegistrationNumber`
- `imtRegistrationDate`
- `tvdeRegistrationNumber`
- `tvdeRegistrationDate`
- `tvdeRegistrationExpiryDate`
- `tvdeRegistrationEvidenceUrl`

If `tvdeRegistrationExpiryDate` is supplied, it must be in the future at submission/approval.

---

## 6. Document validation

| Field | Rule |
|---|---|
| `category` | Required enum |
| `label` | Required when category is `OTHER`, maximum 120 characters |
| `documentNumber` | Optional, maximum 120 characters |
| `fileUrl` | Required URL from `vehicle-documents` |
| `issuedAt` | Optional ISO 8601 |
| `expiresAt` | Required for registration/insurance/inspection; future for mandatory categories |
| version | Positive integer, server-assigned |
| status | Server-assigned document lifecycle status |

Document review:

- `status` must be `UNDER_REVIEW`, `VERIFIED`, `REJECTED` or `RESUBMISSION_REQUIRED`;
- `reason` is required for `REJECTED` and `RESUBMISSION_REQUIRED`;
- only the current version can be reviewed.

---

## 7. Vehicle review

`PATCH /vehicles/:id/review` requires:

```json
{ "decision": "APPROVED" }
```

or

```json
{ "decision": "REJECTED", "reason": "..." }
```

`approvalStatus` is accepted as a legacy alias for `decision`; `adminNote` is accepted as a legacy
alias for `reason`.

Rejection reason: 3–1000 characters.

---

## 8. Suspension and deactivation

| Action | Body |
|---|---|
| Suspend | `{ "reason": "..." }` |
| Deactivate | `{ "reason": "..." }` |

Reason: 3–1000 characters, mandatory.

Reinstate/reactivate accept an optional `note` up to 1000 characters.

---

## 9. Pagination and filters

| Field | Rule |
|---|---|
| `page` | Integer ≥ 1, default 1 |
| `limit` | Integer 1–100, default 20 |
| `status` | `VehicleApprovalStatus` enum |
| `search` | Maximum 120 characters |
| `operatorId` | UUID, Admin list only |

---

## 10. File uploads

Vehicle documents:

- folder `vehicle-documents`;
- JPEG, PNG, WEBP or PDF;
- existing upload size limit;
- URL must point to the storage provider.

Vehicle photos:

- folder `vehicle-photos`;
- 1–5 saved URLs;
- duplicates are ignored;
- total saved photos cannot exceed 5.
