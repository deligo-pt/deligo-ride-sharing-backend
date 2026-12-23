# Part 6 — Error Responses & Troubleshooting

All errors come from the global error handler:

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Cannot confirm an association in ACTIVE status.",
  "code": "ASSOCIATION_INVALID_STATE",
  "errorSources": [
    { "path": "", "message": "Cannot confirm an association in ACTIVE status." }
  ]
}
```

Validation errors add field-level sources:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [
    { "path": "contractEndDate", "message": "contractEndDate must be after contractStartDate" },
    { "path": "consent", "message": "You must explicitly accept the association and its contract" }
  ]
}
```

`stack` appears only in development.

---

## 1. HTTP status meaning

| Status | Meaning |
|---|---|
| `400` | Invalid request data, missing required contract, inconsistent dates. |
| `401` | Missing/invalid/expired access token, revoked session, account not active. |
| `403` | Wrong role, no Fleet Manager permission, Driver-initiated feature disabled, requesting party trying to confirm its own termination. |
| `404` | Association/Driver/Operator not found, or the resource belongs to another Operator. |
| `409` | Invalid status transition, duplicate live association/open request, Operator not eligible, consent missing. |
| `422` | Reserved for validation failures raised as `ValidationError`. |
| `429` | Rate limited. |
| `500` | Unexpected server error; details are logged to `error_logs`. |

---

## 2. Domain error codes

### `ASSOCIATION_INVALID_STATE` — 409

The requested action is not allowed from the association's current status.

Common causes:

| Attempt | Required status |
|---|---|
| Accept / reject invitation | `INVITED`, `PENDING_ACCEPTANCE` (legacy `PENDING` also accepted) |
| Operator confirm | `PENDING_REVIEW` |
| Operator reject / cancel invitation | `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW` |
| Suspend | `ACTIVE` |
| Reinstate | `SUSPENDED` |
| Change contract | `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW` |
| Termination request | `ACTIVE`, `SUSPENDED` |
| Termination confirm/decline | `TERMINATION_REQUESTED` |

Refresh the association before retrying; another user may have changed it.

### `ASSOCIATION_DUPLICATE` — 409

The Driver already has:

- a live association (`ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`) with **any** Operator, or
- an open request/invitation with **this** Operator (`INVITED`, `PENDING_ACCEPTANCE`,
  `PENDING_REVIEW`).

Only one live association is permitted. Terminate the existing association or use the existing
open request.

### `ASSOCIATION_CONTRACT_REQUIRED` — 400

A signed contract is required before activation (or acceptance) and one or more fields are
missing:

- `contractType`
- `contractReference`
- `contractStartDate`
- `contractDocumentUrl`
- `contractStatus = SIGNED`
- `contractSignedAt` (auto-set when omitted, but must exist)

Add the missing contract through `PATCH /operator/associations/:id/contract` (or include it in the
invitation). Existing legacy `ACTIVE` associations are never re-validated.

### `ASSOCIATION_CONTRACT_INVALID` — 400

- `contractEndDate` is not after `contractStartDate`.
- `contractStatus = SIGNED` without a `contractReference`.

### `ASSOCIATION_CONSENT_REQUIRED` — 409

The Operator tried to activate an association with no `driverConsentAt`. The Driver must accept
first. For Driver-initiated requests the Operator's approval moves the record to
`PENDING_ACCEPTANCE`; the Driver then accepts.

### `DRIVER_INITIATION_DISABLED` — 403

`ALLOW_DRIVER_INITIATED_ASSOCIATION` is not enabled. The Driver must wait for an invitation. The
endpoint exists but is intentionally closed by default.

### `OPERATOR_NOT_ELIGIBLE` — 409

- Operator is not `APPROVED` (draft, submitted, under review, rejected, suspended, deactivated), or
- no IMT licence number on file, or
- the licence has expired.

Invitations require approval + a licence number. Activation additionally requires a **future**
`licenceExpiresAt`.

### `OPERATOR_LICENCE_EXPIRED` — 409

The Operator's `licenceExpiresAt` is in the past. Activation is refused. Existing associations stop
being dispatchable through the eligibility service (`OPERATOR_LICENCE_EXPIRED` reason).

Renew the date with `PATCH /operator/licence`; the next eligibility check picks it up.

### `OPERATOR_LICENCE_EXPIRY_MISSING` — 409

Activation was attempted while the Operator has no `licenceExpiresAt`. The Operator records/renews
it at any time with `PATCH /operator/licence` (onboarding itself does not accept the dates); it is
required before submitting onboarding. Older Operators approved before this field existed must use
that route before a new association can be activated.

### `OPERATOR_LICENCE_MISSING` — 409

The Operator has no `imtLicenceNumber`. Add it in the onboarding business details before recording
licence dates or activating associations.

### `DRIVER_NOT_ELIGIBLE` — 409

The Driver account is suspended or otherwise cannot receive an invitation.

### `FORBIDDEN` — 403

Generic authorization failure:

- wrong role for the route;
- Fleet Manager without the required permission;
- Fleet Manager membership not `ACTIVE`;
- Driver trying to act on another Driver's association (also returns `404` in some paths);
- a party trying to confirm/decline its own termination request.

### `NOT_FOUND` — 404

The association does not exist **or** belongs to another Operator. The API deliberately does not
distinguish the two for Operator/Fleet Manager routes.

### `CONFLICT` / `VALIDATION_ERROR`

Generic platform codes. Association transitions use the more specific codes above; input shape and
enum errors use `VALIDATION_ERROR` with `errorSources`.

---

## 3. Troubleshooting by symptom

| Symptom | Likely cause | Fix |
|---|---|---|
| `403` on `POST /operator/associations` | Fleet Manager missing `DRIVER_INVITE`, or membership not `ACTIVE` | Owner grants the permission via `/operator/members/:id/permissions`; confirm membership status. |
| `403` on `/operator/members` | Caller is not the `TVDE_OPERATOR` owner | Use the owner account. |
| `404` on an association the operator can see in the DB | Association belongs to another Operator | Use the correct Operator account; IDs are scoped. |
| `409 OPERATOR_NOT_ELIGIBLE` when inviting | Operator not approved / no licence number | Complete onboarding and admin approval. |
| `409 OPERATOR_LICENCE_EXPIRY_MISSING` on confirm | Operator has no licence expiry date | Record it with `PATCH /operator/licence` (onboarding does not accept the dates). |
| `409 OPERATOR_LICENCE_EXPIRY_MISSING` when confirming | Operator has no licence expiry date (often an Operator approved before Part 6) | Record it with `PATCH /operator/licence`, then confirm again. |
| `400` at onboarding submit naming `licenceExpiresAt` | No future licence expiry has been recorded | Call `PATCH /operator/licence` with a future date, then submit. |
| `400 ASSOCIATION_CONTRACT_REQUIRED` when the Driver accepts | Operator sent the invitation without a signed contract | Operator updates the contract, then the Driver accepts again. |
| Contract update unexpectedly returns the status to `PENDING_ACCEPTANCE` | The Driver had already consented; consent is reset by design | Driver must accept the new contract. |
| `409 ASSOCIATION_INVALID_STATE` on confirm | Driver has not accepted yet, or the association is already active | Refresh; wait for `PENDING_REVIEW` with `driverConsentAt`. |
| `409 ASSOCIATION_DUPLICATE` | Driver already live with an Operator or has an open request with this one | Terminate/reuse the existing association. |
| Driver is `ACTIVE` but cannot go online | Operator suspended/licence expired, or KYC/vehicle/assignment invalid | Check `GET /drivers/me/eligibility` and `operatorOperational`. |
| Driver says "I never got the invitation" | Notification storage failed; status stuck at `INVITED` | Check notifications; the Operator can contact the Driver or the association can be reviewed. |

---

## 4. Eligibility reasons relevant to associations

Returned by `GET /drivers/me/eligibility` (and ride flows):

| Code | Meaning |
|---|---|
| `OPERATOR_ASSOCIATION_MISSING` | No live association. |
| `OPERATOR_ASSOCIATION_PENDING` | Invitation/request still open. |
| `OPERATOR_ASSOCIATION_REJECTED` | The latest invitation/request was rejected. |
| `OPERATOR_ASSOCIATION_SUSPENDED` | Association suspended. |
| `OPERATOR_ASSOCIATION_TERMINATED` | Association ended. |
| `OPERATOR_ASSOCIATION_TERMINATION_REQUESTED` | **Warning only** (`warnings`), still operational until confirmed. |
| `OPERATOR_NOT_APPROVED` | Operator is not approved. |
| `OPERATOR_SUSPENDED` | Operator suspended. |
| `OPERATOR_LICENCE_MISSING` | Operator has no IMT licence number. |
| `OPERATOR_LICENCE_EXPIRED` | Operator licence expired. |
| `OPERATOR_LICENCE_EXPIRY_MISSING` | Policy requires an expiry date and it is missing. |

`GET /drivers/me/eligibility` now returns both `reasons` (blocking) and `warnings` (non-blocking).
`OPERATOR_ASSOCIATION_TERMINATION_REQUESTED` appears only in `warnings`.

Association checks are only one part of eligibility: KYC, documents, vehicle approval, vehicle
documents, vehicle assignment and active rides are also evaluated.
