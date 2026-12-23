# Part 9 — Validation Rules

## 1. Query validation

### List

| Field | Rule |
|---|---|
| `status` | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` |
| `eligible` | `true` / `false` |
| `qualified` | `true` / `false` |
| `isAvailable` | `true` / `false` |
| `reasonCode` | non-empty string, max 80 |
| `scope` | one of the eight eligibility scopes |
| `operatorId` | optional UUID (Admin only; ignored on Operator routes) |
| `kycStatus` | KYC enum |
| `search` | max 120 characters |
| `page` | integer ≥ 1, default 1 |
| `limit` | integer 1–100, default 20 |

### History

`trigger` (EligibilityTrigger), `eligible` (`true`/`false`), `page`, `limit`.

### Audit

`action` (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`), `page`, `limit`.

## 2. Recheck

| Field | Rule |
|---|---|
| `note` | optional, trimmed, 3–2000 characters |

An empty body is accepted and treated as `{}`.

## 3. Override creation

| Field | Rule |
|---|---|
| `kind` | `BLOCK` or `EXEMPTION` |
| `reason` | required, trimmed, 3–1000 characters |
| `reasonCodes` | optional array of allow-listed codes; required for `EXEMPTION`; forbidden for `BLOCK` |
| `startsAt` | optional ISO datetime |
| `expiresAt` | optional ISO datetime; must be after `startsAt`; if `startsAt` is omitted it must be in the future |
| `note` | optional, trimmed, 3–2000 characters; stored in audit metadata |

### Exemption allow-list

Only these codes can be suppressed:

- `DRIVER_DOCUMENT_EXPIRED`
- `DRIVER_DOCUMENT_EXPIRY_MISSING`
- `VEHICLE_DOCUMENT_EXPIRED`
- `VEHICLE_DOCUMENT_EXPIRY_MISSING`
- `OPERATOR_LICENCE_EXPIRY_MISSING`

Not exemptible: identity/account, KYC, association, assignment, vehicle-approval and active-ride
reasons. A request containing any other code fails `422`.

## 4. Revoke

| Field | Rule |
|---|---|
| `reason` | required, trimmed, 3–1000 characters |

## 5. Business validation

| Requirement | Rule |
|---|---|
| Account | `ACTIVE`, role `DRIVER`, not deleted |
| Registration | if a `DriverRegistration` exists: `COMPLETED`; otherwise legacy profile path |
| Personal data | registration path requires name, e-mail, phone, DOB, nationality, NIF and address |
| Identity | legacy/versioned identity, selfie, address and tax documents verified |
| Driving licence | `licenseNumber` present and expiry in the future |
| Group 2 | verified driving licence + `licenseNumber` |
| CMTVDE/CMT | `imtDriverRegistrationNumber` present |
| IMT TVDE registration | number present; `imtRegistrationExpiresAt` future when set |
| Criminal check | `PENDING` review; `EXPIRED`/`REJECTED`/lapsed validity blocking |
| Operator | `APPROVED`, not suspended, IMT licence expiry future when set |
| Association | `ACTIVE` (suspended/terminated/absent blocks) |
| Contract | when `contractRequired`: present, not draft, not expired/terminated |
| Vehicle | `APPROVED`; insurance, inspection, registration and TVDE dates future |
| Vehicle documents | current documents `VERIFIED` and unexpired |
| Assignment | one `ACTIVE` assignment, same Operator, no conflict |
| Compliance | manual `BLOCK` and applicable restrictions |
| Fail closed | unreadable data returns `NOT_ELIGIBLE` + `ELIGIBILITY_DATA_UNAVAILABLE` |

## 6. Database checks

| Constraint | Rule |
|---|---|
| partial unique | one `ACTIVE` override per `(driverProfileId, kind)` |
| window | `expiresAt IS NULL OR expiresAt > startsAt` |
| kind | `BLOCK` has zero codes; `EXEMPTION` has at least one |
| revoked | `REVOKED` requires `revokedAt` |
| expired | `EXPIRED` requires `expiresAt` |

## 7. Concurrency

- The partial unique index is the final race-safe guard. The service returns a useful `409` first,
  and maps `P2002` to `ELIGIBILITY_OVERRIDE_CONFLICT`.
- Revocation is a guarded `updateMany` on `status = 'ACTIVE'`; a concurrent revoke cannot overwrite
  the first actor/reason.
- History writes keep using the per-Driver `seq` unique index; Part 9 did not change that mechanism.
- Observers run after commit and are best-effort. The synchronous dispatch/acceptance check remains
  authoritative.
