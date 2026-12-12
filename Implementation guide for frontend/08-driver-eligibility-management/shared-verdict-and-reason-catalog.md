# Shared: Eligibility Verdict and Reason Catalog

## 1. Status precedence

```text
TEMPORARY reason  -> TEMPORARILY_BLOCKED
BLOCKING reason   -> NOT_ELIGIBLE
REVIEW reason     -> ELIGIBILITY_REVIEW
no reasons        -> ELIGIBLE
```

`eligible` is `true` only when no blocking/temporary reason exists. `qualified` ignores
request-context reasons such as an active ride or a vehicle type mismatch.

## 2. Scopes

| Scope | Screen |
|---|---|
| `ACCOUNT` | Account/status |
| `REGISTRATION` | Driver registration |
| `QUALIFICATION` | Licence/IMT/Group 2 |
| `DOCUMENTS` | Driver documents |
| `OPERATOR` | Operator profile/licence |
| `CONTRACT` | Association contract |
| `ASSOCIATION` | Driver–Operator association |
| `VEHICLE` | Vehicle compliance |
| `ASSIGNMENT` | Driver–Vehicle assignment |
| `COMPLIANCE` | Support/compliance |

## 3. Every canonical reason

Use `canonicalReasons[]`. The `message` is the server wording; the action column is what the UI
should offer.

| Code | Scope | Severity | Exact message | User action |
|---|---|---|---|---|
| `DRIVER_ACCOUNT_INACTIVE` | `ACCOUNT` | `BLOCKING` | The Driver account is not active | Contact support; check suspension |
| `REGISTRATION_INCOMPLETE` | `REGISTRATION` | `REVIEW` | Driver registration is not complete | Finish registration |
| `PERSONAL_INFORMATION_MISSING` | `REGISTRATION` | `REVIEW` | Required personal information is missing | Complete personal details |
| `IDENTITY_DOCUMENT_NOT_VERIFIED` | `DOCUMENTS` | `REVIEW` | The identity document is not verified | Open Driver documents/KYC |
| `DRIVING_LICENCE_EXPIRED` | `QUALIFICATION` | `BLOCKING` | The driving licence is missing or expired | Upload a valid licence |
| `GROUP_2_QUALIFICATION_INVALID` | `QUALIFICATION` | `BLOCKING` | The Group 2 professional qualification is not valid | Upload a `GROUP_2` certificate; add the licence number |
| `CMTVDE_CERTIFICATE_INVALID` | `QUALIFICATION` | `BLOCKING` | The CMTVDE/CMT certificate is missing or invalid | Upload a `CMTVDE` certificate |
| `IMT_REGISTRATION_INVALID` | `QUALIFICATION` | `BLOCKING` | The IMT TVDE registration is missing or expired | Add the IMT number; Admin verifies its expiry |
| `CRIMINAL_RECORD_CHECK_REQUIRED` | `COMPLIANCE` | `REVIEW` | A criminal-record or equivalent check is required | Contact support; an Admin records the check |
| `OPERATOR_NOT_APPROVED` | `OPERATOR` | `BLOCKING` | The Operator is not approved | Contact Operator |
| `OPERATOR_LICENCE_EXPIRED` | `OPERATOR` | `BLOCKING` | The Operator IMT TVDE licence has expired | Ask Operator to renew licence |
| `OPERATOR_SUSPENDED` | `OPERATOR` | `BLOCKING` | The Operator is suspended | Contact Operator/support |
| `DRIVER_OPERATOR_ASSOCIATION_INACTIVE` | `ASSOCIATION` | `BLOCKING` | The Driver has no active association with an Operator | Open association screen |
| `CONTRACT_MISSING` | `CONTRACT` | `BLOCKING` | The required contractual relationship is missing | Ask Operator for contract |
| `CONTRACT_EXPIRED` | `CONTRACT` | `BLOCKING` | The contractual relationship has expired or ended | Renew contract |
| `VEHICLE_NOT_APPROVED` | `VEHICLE` | `BLOCKING` | The assigned Vehicle is not approved | Contact Operator |
| `VEHICLE_DOCUMENT_EXPIRED` | `VEHICLE` | `BLOCKING` | A required Vehicle document is missing or expired | Operator renews vehicle documents |
| `VEHICLE_INSURANCE_EXPIRED` | `VEHICLE` | `BLOCKING` | The Vehicle insurance has expired | Operator renews insurance |
| `VEHICLE_INSPECTION_EXPIRED` | `VEHICLE` | `BLOCKING` | The Vehicle periodic inspection has expired | Operator renews inspection |
| `DRIVER_VEHICLE_ASSIGNMENT_MISSING` | `ASSIGNMENT` | `BLOCKING` | The Driver has no active Vehicle assignment | Ask Operator to assign a vehicle |
| `DRIVER_VEHICLE_ASSIGNMENT_INVALID` | `ASSIGNMENT` | `BLOCKING` | The Driver-Vehicle assignment is not operationally valid | Fix association/vehicle/document issue |
| `COMPLIANCE_RESTRICTION_ACTIVE` | `COMPLIANCE` | `BLOCKING` | An active compliance or operational restriction applies | Contact support; do not retry |
| `ELIGIBILITY_DATA_UNAVAILABLE` | `COMPLIANCE` | `BLOCKING` | Eligibility could not be calculated because required data is unavailable | Retry later/support |

`CRIMINAL_RECORD_CHECK_REQUIRED` is `REVIEW` while the check is unrecorded or pending, and
`BLOCKING` once it is rejected or expired.

Some rules exist only in `canonicalReasons[]`: Group 2, CMTVDE, IMT registration and the criminal
record. `reasons[]` can be empty while the Driver is ineligible, so always render
`canonicalReasons[]`. A Vehicle with a mandatory document never uploaded reports
`VEHICLE_DOCUMENT_EXPIRED`, with the missing categories in the reason; an exemption does not clear it.

## 4. Legacy reason codes

`reasons[]` and `reasonCodes[]` keep the older engine vocabulary, for example:

```text
USER_NOT_ACTIVE, USER_SUSPENDED, KYC_NOT_APPROVED, DRIVER_DOCUMENTS_MISSING,
DRIVER_DOCUMENTS_PENDING, DRIVER_DOCUMENTS_REJECTED, DRIVER_DOCUMENT_EXPIRED,
OPERATOR_ASSOCIATION_MISSING, OPERATOR_ASSOCIATION_PENDING,
OPERATOR_ASSOCIATION_SUSPENDED, OPERATOR_ASSOCIATION_TERMINATED,
OPERATOR_NOT_APPROVED, OPERATOR_LICENCE_EXPIRED, OPERATOR_LICENCE_EXPIRY_MISSING,
VEHICLE_ASSIGNMENT_MISSING, VEHICLE_ASSIGNMENT_NOT_ACTIVE, ASSIGNMENT_CONFLICT,
VEHICLE_NOT_APPROVED, VEHICLE_SUSPENDED, VEHICLE_EXPIRED, VEHICLE_DEACTIVATED,
VEHICLE_OPERATOR_MISMATCH, VEHICLE_DOCUMENT_MISSING, VEHICLE_DOCUMENT_EXPIRED,
DRIVER_HAS_ACTIVE_RIDE
```

Use these only for debugging/support. Render `canonicalReasons` in the product UI.

## 5. Overrides in the verdict

`appliedOverrides[]` entries are:

```json
{
  "id": "ov1...",
  "kind": "EXEMPTION",
  "reason": "Document renewal in progress",
  "expiresAt": "2026-12-20T18:00:00.000Z"
}
```

A `BLOCK` makes the verdict `TEMPORARILY_BLOCKED` and adds
`COMPLIANCE_RESTRICTION_ACTIVE`/`DRIVER_MANUALLY_BLOCKED`. An `EXEMPTION` removes only its
allow-listed reason codes.

## 6. UI priority

1. `TEMPORARY`/compliance block: show support/blocked screen.
2. `BLOCKING`: show the first action screen; group all blockers.
3. `REVIEW`: show the review/action-needed screen.
4. `warnings`: non-blocking notices.
5. `appliedOverrides`: explanation, not something the Driver can change.

Do not hide reasons just because `eligible` is false for another reason. Show the full set grouped by
scope.
