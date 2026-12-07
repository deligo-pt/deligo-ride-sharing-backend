# Part 7 — Errors

**Status:** Phase 3 (eligibility reason additions are completed in Phase 4)

Errors use the platform envelope:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "...",
  "code": "VEHICLE_INVALID_STATE",
  "errorSources": [{ "path": "", "message": "..." }]
}
```

---

## 1. HTTP status mapping

| Status | Meaning |
|---|---|
| `400` | Domain state or business rule violation |
| `401` | Missing, expired or revoked access token |
| `403` | Role, membership, permission, Operator approval or ownership failure |
| `404` | Vehicle, document, Operator profile or Driver profile not found |
| `409` | Duplicate plate/VIN or concurrent version conflict |
| `422` | Zod validation failure (`errorSources` lists fields) |
| `500` | Unexpected server/database error |

---

## 2. Vehicle domain errors

| Code | Status | Cause |
|---|---|---|
| `VEHICLE_INVALID_STATE` | 400 | The action is not allowed from the current vehicle status |
| `VEHICLE_INCOMPLETE` | 400 | Required vehicle fields are missing at submission |
| `VEHICLE_DATA_EXPIRED` | 400 | Registration, insurance, inspection or TVDE date has expired |
| `VEHICLE_DOCUMENTS_NOT_READY` | 400 | Current mandatory document missing, rejected or expired |
| `VEHICLE_DOCUMENT_EXPIRY_REQUIRED` | 400 | A mandatory document has no expiry date |
| `VEHICLE_DOCUMENT_EXPIRED` | 400 | The document expiry date is not in the future |
| `VEHICLE_DOCUMENT_NOT_CURRENT` | 400 | A superseded document was reviewed |
| `VEHICLE_NOT_COMPLIANT` | 400 | Vehicle approval attempted before every mandatory document was verified |
| `VEHICLE_OPERATOR_REQUIRED` | 400 | Approval attempted for an operator-less legacy vehicle |
| `VEHICLE_OPERATOR_NOT_APPROVED` | 400 | Approval/reinstatement while the Operator is not approved |
| `VEHICLE_REJECTION_REASON_REQUIRED` | 400 | Vehicle rejection without a reason |
| `DUPLICATE_PLATE` / `CONFLICT` | 409 | Plate or VIN already belongs to another vehicle |

The service reports duplicate fields through the existing `ConflictError` (`409 CONFLICT`). The
message names the plate or VIN.

---

## 3. Authorization errors

| Situation | Response |
|---|---|
| No Operator profile | `404 NOT_FOUND` |
| Operator not approved | `403 FORBIDDEN` |
| Fleet Manager has no active membership | `403 FORBIDDEN` |
| Fleet Manager lacks the permission | `403 FORBIDDEN` with the permission name |
| Another Operator's vehicle ID | `404 NOT_FOUND` |
| Driver calls a mutation route | `403` or route `404` because the route is removed |
| Non-Admin calls review/verify/reinstate/reactivate | `403 FORBIDDEN` |

---

## 4. Validation errors

Common `422` cases:

- invalid `vehicleClass`, `vehicleType`, `inspectionType` or document category;
- invalid ISO 8601 date;
- `expiresAt` not after `issuedAt`/start date;
- manufacturing year outside `1990..next year`;
- invalid 17-character VIN;
- `label` missing for `OTHER`;
- empty update body;
- vehicle rejection without `reason`/`adminNote`;
- document rejection or resubmission without `reason`;
- suspension/deactivation without a 3–1000 character reason;
- invalid URL folder.

---

## 5. Eligibility reasons

Part 4 adds the document-aware reasons. The existing driver eligibility endpoint already reports:

- `VEHICLE_NOT_APPROVED`
- `VEHICLE_SUSPENDED`
- `VEHICLE_OPERATOR_MISMATCH`
- `VEHICLE_DOCUMENT_MISSING`
- `VEHICLE_DOCUMENT_EXPIRED`
- `VEHICLE_DOCUMENT_EXPIRY_MISSING`

Phase 4 adds:

- `VEHICLE_DEACTIVATED`
- `VEHICLE_EXPIRED`
- `VEHICLE_DOCUMENT_REJECTED`
- `VEHICLE_DOCUMENT_PENDING`

---

## 6. Example responses

### Vehicle rejection without a reason

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [
    { "path": "reason", "message": "A reason is required when rejecting a vehicle" }
  ]
}
```

### Approval before documents are verified

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Every mandatory vehicle document must be verified before approval.",
  "code": "VEHICLE_NOT_COMPLIANT",
  "errorSources": [
    {
      "path": "",
      "message": "Every mandatory vehicle document must be verified before approval."
    }
  ]
}
```
