# Part 9 — Errors

All errors use the shared envelope:

```json
{
  "success": false,
  "statusCode": 409,
  "message": "An active BLOCK override already exists for this Driver. Revoke it first.",
  "code": "ELIGIBILITY_OVERRIDE_CONFLICT",
  "errorSources": [{ "path": "", "message": "…" }]
}
```

## 1. HTTP status map

| Status | Meaning |
|---|---|
| `400` | Invalid request/state |
| `401` | Missing/invalid/expired token or revoked session |
| `403` | Role, membership, `DRIVER_VIEW` or Admin-only action |
| `404` | Driver/override not found or outside the Operator scope |
| `409` | Duplicate active override, expired/already revoked, stale state |
| `422` | Zod validation failure |
| `429` | Rate limited |

## 2. Part 9 domain codes

| Code | Status | Cause |
|---|---|---|
| `ELIGIBILITY_OVERRIDE_CONFLICT` | 409 | A live override of the same kind already exists, or a concurrent write won |
| `ELIGIBILITY_OVERRIDE_EXPIRED` | 409 | Revoking an override that already expired |
| `ELIGIBILITY_OVERRIDE_ALREADY_REVOKED` | 409 | Revoking the same override twice |
| `FORBIDDEN` | 403 | Role/membership/permission/Admin-only |
| `NOT_FOUND` | 404 | Driver or override missing or outside scope |
| `VALIDATION_ERROR` | 422 | Invalid query/body/params |

## 3. Canonical eligibility reasons

Part 9 returns `status`, `reasonCodes` and `canonicalReasons` from the central registry
(`src/modules/eligibility/eligibility.reason.ts`):

| Code | Scope | Typical severity |
|---|---|---|
| `DRIVER_ACCOUNT_INACTIVE` | `ACCOUNT` | `BLOCKING` |
| `REGISTRATION_INCOMPLETE` | `REGISTRATION` | `REVIEW` / `BLOCKING` when no profile |
| `PERSONAL_INFORMATION_MISSING` | `REGISTRATION` | `REVIEW` |
| `IDENTITY_DOCUMENT_NOT_VERIFIED` | `DOCUMENTS` | `REVIEW` / `BLOCKING` when rejected/expired |
| `DRIVING_LICENCE_EXPIRED` | `QUALIFICATION` | `BLOCKING` |
| `GROUP_2_QUALIFICATION_INVALID` | `QUALIFICATION` | `BLOCKING` |
| `CMTVDE_CERTIFICATE_INVALID` | `QUALIFICATION` | `BLOCKING` |
| `IMT_REGISTRATION_INVALID` | `QUALIFICATION` | `BLOCKING` |
| `CRIMINAL_RECORD_CHECK_REQUIRED` | `COMPLIANCE` | `REVIEW` / `BLOCKING` |
| `OPERATOR_NOT_APPROVED` | `OPERATOR` | `BLOCKING` |
| `OPERATOR_LICENCE_EXPIRED` | `OPERATOR` | `BLOCKING` |
| `OPERATOR_SUSPENDED` | `OPERATOR` | `BLOCKING` |
| `DRIVER_OPERATOR_ASSOCIATION_INACTIVE` | `ASSOCIATION` | `BLOCKING` |
| `CONTRACT_MISSING` | `CONTRACT` | `BLOCKING` |
| `CONTRACT_EXPIRED` | `CONTRACT` | `BLOCKING` |
| `VEHICLE_NOT_APPROVED` | `VEHICLE` | `BLOCKING` |
| `VEHICLE_DOCUMENT_EXPIRED` | `VEHICLE` | `BLOCKING` |
| `VEHICLE_INSURANCE_EXPIRED` | `VEHICLE` | `BLOCKING` |
| `VEHICLE_INSPECTION_EXPIRED` | `VEHICLE` | `BLOCKING` |
| `DRIVER_VEHICLE_ASSIGNMENT_MISSING` | `ASSIGNMENT` | `BLOCKING` |
| `DRIVER_VEHICLE_ASSIGNMENT_INVALID` | `ASSIGNMENT` | `BLOCKING` |
| `COMPLIANCE_RESTRICTION_ACTIVE` | `COMPLIANCE` | `BLOCKING` / `TEMPORARY` |
| `ELIGIBILITY_DATA_UNAVAILABLE` | `COMPLIANCE` | `BLOCKING` (fail-closed) |

### Status mapping

| Canonical status | Meaning |
|---|---|
| `ELIGIBLE` | No canonical reason. |
| `ELIGIBILITY_REVIEW` | Only `REVIEW` reasons: registration/personal data/pending documents/pending criminal check. |
| `NOT_ELIGIBLE` | At least one `BLOCKING` reason. |
| `TEMPORARILY_BLOCKED` | At least one `TEMPORARY` reason (manual BLOCK, temporarily blocked documents). |

### Legacy engine codes

`reasonCodes` is canonical; `reasons` keeps the detailed Part 2 codes (`VEHICLE_ASSIGNMENT_MISSING`,
`OPERATOR_SUSPENDED`, etc.) for backward compatibility. Part 8 assignment validation keeps its own
`ASSIGNMENT_*` vocabulary; Part 9 does not rename those codes.

`DRIVER_MANUALLY_BLOCKED` remains the legacy detail for an active Admin `BLOCK`; the canonical code
is `COMPLIANCE_RESTRICTION_ACTIVE` with `TEMPORARY` severity.

## 4. Validation failures

| Situation | Response |
|---|---|
| `EXEMPTION` without `reasonCodes` | `422 VALIDATION_ERROR` |
| `BLOCK` with `reasonCodes` | `422 VALIDATION_ERROR` |
| Non-allow-listed `reasonCodes` | `422 VALIDATION_ERROR` |
| `expiresAt <= startsAt` | `422 VALIDATION_ERROR` |
| `expiresAt` in the past and no `startsAt` | `422 VALIDATION_ERROR` |
| `reason` shorter than 3 or longer than 1000 | `422 VALIDATION_ERROR` |
| Invalid UUID | `422 VALIDATION_ERROR` |
| Page `0`, limit `101` | `422 VALIDATION_ERROR` |

## 5. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `409 ELIGIBILITY_OVERRIDE_CONFLICT` on create | An active override of the same kind exists; revoke it first |
| `409 ELIGIBILITY_OVERRIDE_EXPIRED` on revoke | The window already lapsed; it is already ineffective |
| `403` for a Fleet Manager | Membership inactive or `DRIVER_VIEW` missing |
| `404` for a Driver that exists | Another Operator, or the association is terminated |
| `DRIVER_MANUALLY_BLOCKED` despite no obvious data problem | An Admin BLOCK is active |
| A documentary reason disappears without new documents | An Admin EXEMPTION is active; inspect `appliedOverrides` |
| History did not change after an upstream edit | The standing verdict and reason codes were unchanged, or the non-blocking hook is still running |
| An override is still visible but has no effect | `effectiveStatus = EXPIRED`; the next sync persists `EXPIRED` |
