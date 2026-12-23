# Part 9 — Driver Eligibility Workflow

> Derived from `src/modules/driver/eligibility.service.ts`, `src/modules/eligibility/*`, and
> `prisma/schema/eligibility.prisma`.

## Purpose & Scope

The centralized source of truth for whether a Driver may receive and perform rides. Completing
registration, verifying a document, or activating an account does **not** make a Driver eligible —
eligibility is computed from account, registration, qualifications, documents, Operator, contract,
Vehicle and assignment state.

## Actors & Roles

| Actor | Role |
|---|---|
| `DRIVER` | Reads own eligibility/history (`/drivers/me/eligibility`). |
| `TVDE_OPERATOR` / `FLEET_MANAGER` | Read fleet eligibility + history/audit, request recheck (requires `DRIVER_VIEW`). |
| `ADMIN` / `SUPER_ADMIN` | Read, recheck, and manage BLOCK/EXEMPTION overrides. |
| `SYSTEM` | Recalculates on every relevant change and on every dispatch/availability request. |

## The 27 Checks (5 groups)

1. **Account & registration:** account status, registration status, personal info, professional
   info, account restrictions.
2. **Documents & qualifications:** identity document, driving licence, Group 2, CMTVDE/CMT, IMT TVDE
   registration, criminal-record check, other mandatory documents.
3. **Operator & contract:** operator approval, operator licence, active association, contractual
   relationship, contract validity, operator/association restrictions.
4. **Vehicle & assignment:** vehicle approval, vehicle documents, insurance, inspection, TVDE
   registration, active assignment, assignment validity/restrictions.
5. **Compliance:** legal/platform restrictions, active suspensions on Driver/Operator/Vehicle/
   assignment.

## Status & Reason Model

Statuses: `ELIGIBLE`, `ELIGIBILITY_REVIEW`, `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED`.

Canonical reason codes are maintained centrally in `eligibility.reason.ts`
(`DRIVER_ACCOUNT_INACTIVE`, `REGISTRATION_INCOMPLETE`, `IDENTITY_DOCUMENT_NOT_VERIFIED`,
`DRIVING_LICENCE_EXPIRED`, `GROUP_2_QUALIFICATION_INVALID`, `CMTVDE_CERTIFICATE_INVALID`,
`IMT_REGISTRATION_INVALID`, `CRIMINAL_RECORD_CHECK_REQUIRED`, `OPERATOR_NOT_APPROVED`,
`OPERATOR_LICENCE_EXPIRED`, `OPERATOR_SUSPENDED`, `DRIVER_OPERATOR_ASSOCIATION_INACTIVE`,
`CONTRACT_MISSING`, `CONTRACT_EXPIRED`, `VEHICLE_NOT_APPROVED`, `VEHICLE_DOCUMENT_EXPIRED`,
`VEHICLE_INSURANCE_EXPIRED`, `VEHICLE_INSPECTION_EXPIRED`, `DRIVER_VEHICLE_ASSIGNMENT_MISSING`,
`DRIVER_VEHICLE_ASSIGNMENT_INVALID`, `COMPLIANCE_RESTRICTION_ACTIVE`, `ELIGIBILITY_DATA_UNAVAILABLE`),
each with a `scope` and `severity` (`BLOCKING` / `REVIEW` / `TEMPORARY`). Multiple reasons per Driver
are supported.

## Step-by-Step Flow

```
change (registration/doc/qualification/operator/association/contract/vehicle/assignment/override)
  └▶ EligibilityService.observeDriver*(..., trigger)
       └▶ evaluate snapshot → legacy reasons + canonical reasons → status
            ├▶ appendHistoryIfChanged (seq, previous/status, reasons, calculatedAt, trigger)
            ├▶ upsert DriverEligibility cache
            └▶ if status changed → DriverEligibilityAudit STATUS_CHANGED (+ dispatch sync, Part 10)
```

The verdict is **fail-closed**: a missing snapshot → `DRIVER_ACCOUNT_INACTIVE`; missing profile →
`REGISTRATION_INCOMPLETE`; a data-read failure during dispatch → `ELIGIBILITY_DATA_UNAVAILABLE` /
`NOT_ELIGIBLE`.

## State Transitions

`ELIGIBLE ⇄ NOT_ELIGIBLE / ELIGIBILITY_REVIEW / TEMPORARILY_BLOCKED`. History is append-only; only
changes are recorded (repeated identical outcomes write nothing).

## Side Effects / Hooks / Redis & Audit

- **History:** `DriverEligibilityHistory` (previous/status, canonical reasons, `calculatedAt`,
  `trigger`) — now exposed fully by the history API.
- **Cache:** `DriverEligibility` (latest status + reasonCodes + reasons + calculatedAt + trigger).
- **Audit:** `DriverEligibilityAudit` `STATUS_CHANGED` on standing changes + management actions
  (`RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`).
- **Redis + dispatch (Part 10):** non-dispatchable transitions clear Redis availability/location.
- **Overrides:** a BLOCK adds `COMPLIANCE_RESTRICTION_ACTIVE` (TEMPORARY); an EXEMPTION suppresses a
  narrow allow-list of documentary/date reasons; both are audited and notify the Driver.

## Failure & Edge-Case Handling

- Every trigger is best-effort after commit: a history/observation failure never fails the upstream
  business action.
- A suspended/invalid Operator, inactive association, unapproved/non-compliant vehicle, or
  invalid/terminated assignment all block eligibility.
- Config-gated policy flags (`config.dispatch.*`) relax nothing in production; the default requires an
  approved Operator and association.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET | `/api/v1/drivers/me/eligibility`, `/drivers/me/eligibility/history` | DRIVER |
| GET | `/api/v1/admin/driver-eligibility/`, `/:driverProfileId`, `/:driverProfileId/history`, `/:driverProfileId/audit` | ADMIN |
| POST | `/api/v1/admin/driver-eligibility/:driverProfileId/recheck`, `/overrides` | ADMIN |
| PATCH | `/api/v1/admin/driver-eligibility/:driverProfileId/overrides/:overrideId/revoke` | ADMIN |
| GET | `/api/v1/operator/driver-eligibility/`, `/:driverProfileId`, `/:driverProfileId/history`, `/:driverProfileId/audit` | TVDE_OPERATOR, FLEET_MANAGER |
| POST | `/api/v1/operator/driver-eligibility/:driverProfileId/recheck` | TVDE_OPERATOR, FLEET_MANAGER |
