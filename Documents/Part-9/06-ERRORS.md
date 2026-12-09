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

## 3. Eligibility reason codes

Part 9 adds one blocker:

| Code | Scope | Meaning |
|---|---|---|
| `DRIVER_MANUALLY_BLOCKED` | `DRIVER` | An active Admin `BLOCK` override applies |

The existing Part 2 codes are unchanged: `USER_NOT_FOUND`, `USER_NOT_DRIVER`, `USER_NOT_ACTIVE`,
`USER_SUSPENDED`, `DRIVER_PROFILE_MISSING`, `DRIVER_PROFILE_DELETED`, `DRIVER_SUSPENDED`,
`DRIVER_BLOCKED`, `KYC_NOT_APPROVED`, document reasons, Operator/association reasons,
assignment/vehicle reasons, `VEHICLE_TYPE_MISMATCH` and `DRIVER_HAS_ACTIVE_RIDE`.

Part 8 assignment validation keeps its own vocabulary (`ASSIGNMENT_*`, `DRIVER_LICENCE_*`,
`VEHICLE_*`). Part 9 does not rename those codes.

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
