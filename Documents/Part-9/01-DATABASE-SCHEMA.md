# Part 9 — Database Schema

**Module:** Driver Eligibility Management  
**New tables:** `driver_eligibility`, `driver_eligibility_overrides`, `driver_eligibility_audit`
**Existing table extended:** `driver_eligibility_history` (canonical status/reasons/calculatedAt)
**Migrations:** `20261210120000_part9_driver_eligibility_management`,
`20261210150000_part9_canonical_eligibility_status`

---

## 1. Where the data lives

| Table | Purpose |
|---|---|
| `driver_eligibility` | Latest calculated canonical status, reason codes and calculation time. A cache, never the source of truth. |
| `driver_eligibility_history` | Append-only standing-eligibility changes (Part 2, extended with canonical status/reasons). |
| `driver_eligibility_overrides` | Audited manual `BLOCK` / `EXEMPTION` decisions. |
| `driver_eligibility_audit` | Append-only management audit: rechecks, override lifecycle and status changes. |
| `driver_profiles` | The Driver being evaluated, plus IMT expiry and criminal-record evidence. |
| `users` | Actor for overrides, audits and the Driver account. |
| `driver_operator_associations` | Operator scope, live association and contract workflow marker. |
| `vehicles`, `vehicle_documents`, `driver_vehicle_assignments` | Inputs to the verdict. |

```text
driver_profiles 1 ──1 driver_eligibility
                 ├──* driver_eligibility_overrides
                 ├──* driver_eligibility_audit
                 └──* driver_eligibility_history

users 1 ──* driver_eligibility_overrides (createdBy / revokedBy)
users 1 ──* driver_eligibility_audit    (actor)
```

## 2. Canonical status

`DriverEligibilityStatus`:

| Value | Meaning |
|---|---|
| `ELIGIBLE` | Every mandatory condition is satisfied. |
| `ELIGIBILITY_REVIEW` | A missing/pending requirement that can be resolved (registration, personal data, pending documents, pending criminal check). |
| `NOT_ELIGIBLE` | A blocking failure: expired/rejected evidence, suspended Operator, inactive association, missing/expired contract, unapproved Vehicle, missing/invalid assignment. |
| `TEMPORARILY_BLOCKED` | A temporary administrative or compliance restriction (`BLOCK`, temporarily blocked documents). |

Precedence: `TEMPORARILY_BLOCKED` → `NOT_ELIGIBLE` → `ELIGIBILITY_REVIEW` → `ELIGIBLE`.

### `driver_eligibility`

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `driverProfileId` | `TEXT` | Unique FK → `driver_profiles.id`, `ON DELETE CASCADE`. |
| `status` | enum | Canonical status. |
| `reasonCodes` | `TEXT[]` | Canonical codes. |
| `reasons` | `JSONB?` | Structured canonical reasons. |
| `calculatedAt` | `TIMESTAMP` | Calculation time. |
| `trigger` | enum | What caused the calculation. |
| `createdAt`, `updatedAt` | `TIMESTAMP` | |

Indexes: `status`, `calculatedAt`, unique `driverProfileId`. Updated by `observe`; not editable through the API.

---

## 3. `EligibilityTrigger`

Existing values:

`AVAILABILITY_REQUEST`, `DISPATCH_DISCOVERY`, `SCHEDULED_DISPATCH`, `RIDE_ACCEPTANCE`,
`RIDE_CLOSED`, `MANUAL_CHECK`.

Part 9 adds:

| Value | Written by |
|---|---|
| `KYC_REVIEW` | Driver KYC approval, rejection, suspension, unblock |
| `DOCUMENT_REVIEW` | Versioned Driver document verification/rejection/reconciliation |
| `ASSOCIATION_CHANGE` | Association activation, suspension, reinstatement, termination |
| `OPERATOR_CHANGE` | Operator approval/rejection/suspension/unblock or licence change |
| `VEHICLE_CHANGE` | Vehicle approval/rejection/suspension/deactivation/expiry or document review |
| `ASSIGNMENT_CHANGE` | Assignment create/change/suspend/reactivate/terminate |
| `OVERRIDE_CHANGE` | Manual override created, revoked or expired |
| `USER_STATUS_CHANGE` | Admin changes a Driver account status |
| `REGISTRATION_CHANGE` | Driver registration created, saved, submitted, completed or cancelled |
| `CONTRACT_CHANGE` | Association contract updated |
| `DISPATCH_CHECK` | Fail-closed ride booking/dispatch validation |

A row is still written only when the **standing** verdict or its reason-code set changes.

### Canonical columns added to `driver_eligibility_history`

| Column | Type | Notes |
|---|---|---|
| `previousStatus` | enum? | Status before this calculation. |
| `status` | enum | Canonical status at this calculation. |
| `reasons` | `JSONB?` | Structured canonical reasons at this calculation. |
| `calculatedAt` | `TIMESTAMP` | Calculation time. |

The legacy `eligible` and `reasonCodes` columns remain for compatibility. New rows populate both the
legacy and canonical representations.

---

## 4. `driver_eligibility_overrides`

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `driverProfileId` | `TEXT` | FK → `driver_profiles.id`, `ON DELETE CASCADE`. |
| `kind` | enum | `BLOCK` or `EXEMPTION`. |
| `status` | enum | `ACTIVE`, `REVOKED`, `EXPIRED`. Default `ACTIVE`. |
| `reasonCodes` | `TEXT[]` | Required for `EXEMPTION`, empty for `BLOCK`. |
| `reason` | `TEXT` | Human reason, required. |
| `startsAt` | `TIMESTAMP` | Default now. A future start schedules the override. |
| `expiresAt` | `TIMESTAMP?` | Null means no expiry until revoked. |
| `createdById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `revokedAt` | `TIMESTAMP?` | Set when revoked. |
| `revokedById` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. |
| `revocationReason` | `TEXT?` | Required by the revoke API. |
| `createdAt`, `updatedAt` | `TIMESTAMP` | |

### Enums

`DriverEligibilityOverrideKind`: `BLOCK`, `EXEMPTION`.

`DriverEligibilityOverrideStatus`: `ACTIVE`, `REVOKED`, `EXPIRED`.

### Indexes and constraints

| Name | Definition | Purpose |
|---|---|---|
| `driver_eligibility_overrides_driverProfileId_kind_active_key` | partial unique on `(driverProfileId, kind)` where `status = 'ACTIVE'` | At most one live override of each kind per Driver. |
| `driver_eligibility_overrides_driverProfileId_status_idx` | `(driverProfileId, status)` | Driver lookups. |
| `driver_eligibility_overrides_driverProfileId_kind_status_idx` | `(driverProfileId, kind, status)` | Duplicate/active checks. |
| `driver_eligibility_overrides_status_expiresAt_idx` | `(status, expiresAt)` | Expiry sweep. |
| `driver_eligibility_overrides_window_chk` | `expiresAt IS NULL OR expiresAt > startsAt` | Valid window. |
| `driver_eligibility_overrides_kind_chk` | `BLOCK` has no codes; `EXEMPTION` has at least one | Correct payload persisted. |
| `driver_eligibility_overrides_revoked_chk` | `REVOKED` requires `revokedAt` | Auditable revocation. |
| `driver_eligibility_overrides_expired_chk` | `EXPIRED` requires `expiresAt` | Auditable expiry. |

> The partial unique index is the race-safe final guard. The service checks first and maps a
> `P2002` to `409 ELIGIBILITY_OVERRIDE_CONFLICT`.

---

## 5. `driver_eligibility_audit`

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT` (UUID) | Primary key. |
| `driverProfileId` | `TEXT` | FK → `driver_profiles.id`, `ON DELETE CASCADE`. |
| `action` | enum | `RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`. |
| `actorId` | `TEXT?` | FK → `users.id`, `ON DELETE SET NULL`. Null for system expiry. |
| `actorRole` | `TEXT?` | Role held at the time; `SYSTEM` for expiry. |
| `reason` | `TEXT?` | Recheck note, override reason or revocation reason. |
| `metadata` | `JSONB?` | Override id, kind, codes, window, and the verdict snapshot for rechecks. |
| `createdAt` | `TIMESTAMP` | Default now. |

Index: `(driverProfileId, createdAt)`. The API never updates or deletes audit rows.

### History vs audit

| Table | Answers |
|---|---|
| `driver_eligibility_history` | “What did the eligibility verdict become, and why?” |
| `driver_eligibility_audit` | “Who asked for a management action, and why?” |

Both are needed: a recheck that finds no change writes an audit row but no history row.

---

## 5.1 New compliance evidence on existing tables

`driver_profiles`:

| Column | Type | Notes |
|---|---|---|
| `imtRegistrationExpiresAt` | `TIMESTAMP?` | IMT TVDE registration expiry; null means presence-only check. |
| `criminalRecordStatus` | enum? | `NOT_REQUIRED`, `PENDING`, `VALID`, `EXPIRED`, `REJECTED`. Null means not applicable. |
| `criminalRecordCheckedAt` | `TIMESTAMP?` | When the check was done. |
| `criminalRecordValidUntil` | `TIMESTAMP?` | Validity end date. |

`driver_operator_associations`:

| Column | Type | Notes |
|---|---|---|
| `contractRequired` | `BOOLEAN` default `false` | True for associations using the contract workflow. Legacy/seed rows stay false so they are not retroactively blocked. |

## 6. Migration notes

The migrations are additive and forward-only.

`20261210120000_part9_driver_eligibility_management`:

1. adds the eight management `EligibilityTrigger` values;
2. creates the override/audit enums and tables;
3. adds the partial unique index and CHECK constraints;
4. adds the foreign keys and lookup indexes.

`20261210150000_part9_canonical_eligibility_status`:

1. adds the canonical status enum and `driver_eligibility` cache;
2. adds canonical status/reasons/calculatedAt to history and backfills old rows;
3. seeds the cache from each Driver's latest history row;
4. adds IMT expiry and criminal-record evidence to `driver_profiles`;
5. adds `contractRequired` to `driver_operator_associations`.

No existing enum value, column or row is removed.
