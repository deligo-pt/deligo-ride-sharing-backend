# Part 8 — Errors

All errors use the shared envelope:

```json
{
  "success": false,
  "statusCode": 409,
  "message": "…",
  "code": "ASSIGNMENT_CONFLICT",
  "errorSources": [{ "path": "driverProfileId", "message": "…" }]
}
```

## 1. HTTP status map

| Status | Meaning |
|---|---|
| `400` | Invalid request/state, unchanged replacement |
| `401` | Missing/invalid/expired token or revoked session |
| `403` | Role, membership, permission or Operator-approval failure |
| `404` | Assignment/Driver/Vehicle not found or outside the Operator scope |
| `409` | Eligibility, compliance, conflict or invalid lifecycle state |
| `422` | Zod validation failure |
| `429` | Rate limited |

## 2. Domain codes

| Code | Status | Cause |
|---|---|---|
| `ASSIGNMENT_INVALID_STATE` | 409 | Action not allowed from the current status |
| `ASSIGNMENT_UNCHANGED` | 400 | Change body resolves to the same Driver and Vehicle |
| `ASSIGNMENT_CONFLICT` | 409 | Driver or Vehicle already has a live assignment |
| `ASSIGNMENT_DRIVER_NOT_ELIGIBLE` | 409 | Driver-side validation failed |
| `ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` | 409 | Vehicle-side validation failed |
| `ASSIGNMENT_NOT_ELIGIBLE` | 409 | Both Driver and Vehicle have blockers |
| `ASSIGNMENT_REACTIVATION_BLOCKED` | 409 | Reactivation checks failed |
| `FORBIDDEN` | 403 | RBAC/membership/Operator approval |
| `NOT_FOUND` | 404 | Resource missing or outside the Operator scope |
| `VALIDATION_ERROR` | 422 | Request body/query/params invalid |

## 3. Eligibility reason codes

Driver/Operator:

`USER_NOT_DRIVER`, `USER_NOT_ACTIVE`, `USER_SUSPENDED`, `USER_DELETED`,
`DRIVER_PROFILE_DELETED`, `DRIVER_SUSPENDED`, `KYC_NOT_APPROVED`,
`DRIVER_LICENCE_NUMBER_MISSING`, `DRIVER_IMT_REGISTRATION_MISSING`,
`DRIVER_DOCUMENTS_MISSING`, `DRIVER_DOCUMENTS_PENDING`, `DRIVER_DOCUMENTS_REJECTED`,
`DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING`, `DRIVER_LICENCE_EXPIRED`,
`OPERATOR_ASSOCIATION_MISSING`, `OPERATOR_ASSOCIATION_NOT_ACTIVE`,
`OPERATOR_ASSOCIATION_SUSPENDED`, `OPERATOR_ASSOCIATION_TERMINATION_REQUESTED`,
`OPERATOR_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `OPERATOR_LICENCE_MISSING`,
`OPERATOR_LICENCE_EXPIRED`, `OPERATOR_LICENCE_EXPIRY_MISSING`.

Vehicle:

`VEHICLE_OPERATOR_MISMATCH`, `VEHICLE_NOT_APPROVED`, `VEHICLE_SUSPENDED`,
`VEHICLE_DEACTIVATED`, `VEHICLE_EXPIRED`, `VEHICLE_REGISTRATION_MISSING`,
`VEHICLE_REGISTRATION_EXPIRED`, `VEHICLE_INSURANCE_MISSING`, `VEHICLE_INSURANCE_EXPIRED`,
`VEHICLE_INSPECTION_MISSING`, `VEHICLE_INSPECTION_EXPIRED`,
`VEHICLE_TVDE_REGISTRATION_MISSING`, `VEHICLE_TVDE_REGISTRATION_EXPIRED`,
`VEHICLE_DOCUMENT_MISSING`, `VEHICLE_DOCUMENT_NOT_VERIFIED`,
`VEHICLE_DOCUMENT_EXPIRY_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`.

Operational validity:

`ASSIGNMENT_PENDING`, `ASSIGNMENT_SUSPENDED`, `ASSIGNMENT_TERMINATED`,
`ASSIGNMENT_REPLACED`, `ASSIGNMENT_NOT_ACTIVE`, `ASSIGNMENT_DRIVER_MISSING`,
`ASSIGNMENT_VEHICLE_MISSING`, `OPERATOR_MISSING`.

## 4. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `409 ASSIGNMENT_DRIVER_NOT_ELIGIBLE` | No ACTIVE association, KYC not approved, missing/expired licence or IMT number, or document blocker |
| `409 ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` | Vehicle not APPROVED, missing/expired document or compliance date |
| `409 ASSIGNMENT_CONFLICT` | Driver or Vehicle already has an ACTIVE/SUSPENDED assignment |
| `409 ASSIGNMENT_INVALID_STATE` | Suspend/change attempted from the wrong status |
| `409 ASSIGNMENT_REACTIVATION_BLOCKED` | The world changed while the assignment was suspended |
| `404` on an assignment that exists | It belongs to another Operator |
| `403` for a Fleet Manager | Membership inactive or permission missing |
| `isOperationallyValid=false` on an ACTIVE row | The association, Operator, Driver or Vehicle changed after creation |
