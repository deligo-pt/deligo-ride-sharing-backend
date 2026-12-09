# Part 9 — Workflows

## 1. The verdict pipeline

Part 9 reuses `EligibilityService.evaluateOne` / `evaluate`. The pipeline is unchanged:

1. user exists, role `DRIVER`, account `ACTIVE`, not deleted;
2. Driver profile exists, not deleted, not suspended;
3. KYC is `APPROVED`;
4. mandatory Driver documents are present, verified and unexpired;
5. a live Driver–Operator association exists;
6. the Operator is `APPROVED`, has an IMT licence number and a valid licence;
7. an `ACTIVE` Vehicle assignment exists with no conflict;
8. the Vehicle is `APPROVED`, belongs to the Operator and its documents/dates are valid;
9. no active ride (unless the caller explicitly ignores it);
10. the requested Vehicle type matches (context only);
11. active manual overrides are applied last.

The verdict returns:

- `status`: `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE` or `TEMPORARILY_BLOCKED`;
- `eligible`: may receive a dispatch / go online **now**;
- `qualified`: eligible apart from request context (active ride, vehicle type);
- `reasonCodes` / `canonicalReasons`: the central Part 9 vocabulary;
- `reasons`: the detailed legacy engine codes, kept for backward compatibility;
- `warnings`: non-blocking gaps;
- `appliedOverrides`: active overrides that changed the verdict;
- `calculatedAt`: calculation time.

### Canonical status precedence

1. any `TEMPORARY` reason → `TEMPORARILY_BLOCKED`;
2. any `BLOCKING` reason → `NOT_ELIGIBLE`;
3. any `REVIEW` reason → `ELIGIBILITY_REVIEW`;
4. otherwise `ELIGIBLE`.

Registration completion, account activation, an approved document or a new assignment is never enough
by itself.

### Additional Part 9 checks

| Area | Check |
|---|---|
| Account | active, role `DRIVER`, not deleted |
| Registration | when a `DriverRegistration` exists, it must be `COMPLETED`; required personal/address data must be present |
| Identity | legacy document or current versioned identity/selfie/address/tax records verified and unexpired |
| Licence | `licenseNumber` present; driving licence not expired |
| Group 2 | represented by the verified driving licence plus `licenseNumber` |
| CMTVDE/CMT | `imtDriverRegistrationNumber` present |
| IMT TVDE registration | number present; `imtRegistrationExpiresAt` not expired |
| Criminal record | when recorded: `PENDING` = review; `EXPIRED`/`REJECTED`/lapsed validity = blocking |
| Operator | `APPROVED`, not suspended, IMT licence not expired |
| Association | live `ACTIVE`/`SUSPENDED`/`TERMINATION_REQUESTED`; suspended is blocking |
| Contract | when `contractRequired`, missing or expired contract blocks |
| Vehicle | `APPROVED`; insurance, inspection, registration and TVDE registration current |
| Vehicle documents | current documents verified and unexpired |
| Assignment | one `ACTIVE` assignment, same Operator, no conflict |
| Compliance | account/association/Vehicle/assignment restrictions and manual `BLOCK` |
| Availability of data | dispatch validation fails closed if the calculation cannot read required data |

### Fail-closed dispatch check

`EligibilityService.validateDriverForDispatch(userId, options, db?)` returns:

```ts
{
  eligible: boolean;
  status: DriverEligibilityStatus;
  reasons: CanonicalEligibilityReason[];
  legacyReasons: EligibilityReason[];
  result?: EligibilityResult;
  error?: string;
}
```

If the database or any required read fails, it returns `eligible: false`, `status: 'NOT_ELIGIBLE'`
and `ELIGIBILITY_DATA_UNAVAILABLE`; it never throws permission to continue.

## 2. `BLOCK`

**Who:** Admin.

1. An `ACTIVE` `BLOCK` is created with actor, reason, `startsAt` and optional `expiresAt`.
2. The evaluator adds `DRIVER_MANUALLY_BLOCKED` to `reasons`, so `eligible` and `qualified` are
   false.
3. The Driver is switched offline by the normal `observe` path.
4. `OVERRIDE_CREATED` is audited.
5. A Driver notification is dispatched after the commit (failure never fails the action).

A new `BLOCK` is refused while another `BLOCK` is active (`409 ELIGIBILITY_OVERRIDE_CONFLICT`).

## 3. `EXEMPTION`

**Who:** Admin.

1. An `ACTIVE` `EXEMPTION` is created with one or more allow-listed reason codes.
2. The evaluator removes only those codes from the blocking reasons.
3. The underlying state is **not** changed. Documents, expiry dates, KYC and associations remain
   exactly as they were.
4. `appliedOverrides` exposes the exemption in admin/operator/driver responses.
5. The Driver is still ineligible for every non-exempt reason.

Allow-listed codes:

`DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`,
`VEHICLE_DOCUMENT_EXPIRY_MISSING`, `OPERATOR_LICENCE_EXPIRY_MISSING`.

Identity, account, KYC, association, assignment and vehicle-approval blockers are never exemptible.

## 4. Revoke

**Who:** Admin.

1. Load the override inside the Driver scope.
2. Refuse an already `REVOKED` or `EXPIRED` row with a `409`.
3. Guarded update `ACTIVE` → `REVOKED`, with `revokedAt`, `revokedById`, `revocationReason`.
4. Write `OVERRIDE_REVOKED`.
5. Re-evaluate the Driver and write history if the verdict changed.
6. Notify the Driver.

## 5. Expiry

An override with `expiresAt` in the past is ignored by the evaluator even before it is persisted as
`EXPIRED`.

The management layer synchronises expiry on detail, recheck, create and revoke:

1. find `ACTIVE` overrides with `expiresAt <= now`;
2. guarded update to `EXPIRED`;
3. write `OVERRIDE_EXPIRED` with actor role `SYSTEM`;
4. re-evaluate the Driver under `OVERRIDE_CHANGE`.

The partial unique index only considers `ACTIVE`, so an expired row does not block a replacement.

## 6. Recheck

**Who:** Admin, or Operator/Fleet Manager with `DRIVER_VIEW`.

1. Evaluate the Driver.
2. `EligibilityService.observe` writes history only if the standing verdict or codes changed.
3. Always write a `RECHECKED` audit row with the actor and verdict metadata.
4. Return the current verdict.

## 7. Automatic re-evaluation hooks

Part 9 closes the “stale until the next dispatch” gap. After the relevant transaction commits:

| Change | Service | Trigger |
|---|---|---|
| KYC approve/reject/suspend/unblock | `kyc.transition.ts` | `KYC_REVIEW` |
| Driver document verify/reject/reconcile | `driver-document.version.service.ts` | `DOCUMENT_REVIEW` |
| Driver registration save/submit/cancel/complete | `driver-registration.service.ts` | `REGISTRATION_CHANGE` |
| Association contract update | `association.service.ts` | `CONTRACT_CHANGE` |
| Association activate/suspend/reinstate/terminate | `association.service.ts` | `ASSOCIATION_CHANGE` |
| Operator approve/reject/suspend/unblock/licence | `kyc.service.ts`, `operator.service.ts` | `OPERATOR_CHANGE` |
| Vehicle approve/reject/suspend/deactivate/reinstate/reactivate/expire/document review | `vehicle.service.ts`, `vehicle.expiry.service.ts` | `VEHICLE_CHANGE` |
| Assignment create/change/suspend/reactivate/terminate | `assignment.service.ts` | `ASSIGNMENT_CHANGE` |
| Admin changes Driver account status | `user.service.ts` | `USER_STATUS_CHANGE` |
| Override create/revoke/expire | `eligibility.service.ts` | `OVERRIDE_CHANGE` |
| Booking/dispatch check | `validateDriverForDispatch` | `DISPATCH_CHECK` |

The hooks are non-blocking after commit: a history/observation failure cannot turn a committed
business action into an error response. They are also best-effort by design; the authoritative
check at dispatch/acceptance still runs the engine synchronously.

## 8. History and audit

- History records **state**: `seq`, `previousEligible`, `eligible`, `reasonCodes`, `trigger`.
- Audit records **management action**: actor, role, reason, metadata.
- A repeated evaluation with the same state writes no history row.
- An override that changes nothing still writes its audit row.
- Neither table is updated or deleted by the API.
