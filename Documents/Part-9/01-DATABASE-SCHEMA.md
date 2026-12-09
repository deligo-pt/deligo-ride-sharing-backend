# Part 9 — Database Schema

**Module:** Driver Eligibility Management  
**New tables:** `driver_eligibility_overrides`, `driver_eligibility_audit`  
**Existing table extended:** `driver_eligibility_history` uses the extended `EligibilityTrigger` enum  
**Migration:** `20261210120000_part9_driver_eligibility_management`

---

## 1. Where the data lives

| Table | Purpose |
|---|---|
| `driver_eligibility_history` | Append-only standing-eligibility changes (Part 2 / Sprint 2, reused). |
| `driver_eligibility_overrides` | Audited manual `BLOCK` / `EXEMPTION` decisions. |
| `driver_eligibility_audit` | Append-only management audit: rechecks and override lifecycle. |
| `driver_profiles` | The Driver being evaluated. |
| `users` | Actor for overrides, audits and the Driver account. |
| `driver_operator_associations` | Operator scope and live-association check. |
| `vehicles`, `vehicle_documents`, `driver_vehicle_assignments` | Inputs to the verdict. |

```text
driver_profiles 1 ──* driver_eligibility_overrides
                 ├──* driver_eligibility_audit
                 └──* driver_eligibility_history

users 1 ──* driver_eligibility_overrides (createdBy / revokedBy)
users 1 ──* driver_eligibility_audit    (actor)
```

---

## 2. `EligibilityTrigger`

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

A row is still written only when the **standing** verdict or its reason-code set changes.

---

## 3. `driver_eligibility_overrides`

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

## 4. `driver_eligibility_audit`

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

## 5. Migration notes

The migration is additive and forward-only:

1. adds the eight new `EligibilityTrigger` values;
2. creates the two override/audit enums and tables;
3. adds the partial unique index and CHECK constraints;
4. adds the foreign keys and lookup indexes.

No existing table, column, enum value or row is changed or removed.
