# Part 6 — Validation Rules & Limits

This page lists everything the API rejects, so frontends can validate before sending and map errors
to fields. The runtime can return `422 VALIDATION_ERROR` with `errorSources[]` for these rules.

---

## 1. Common rules

| Rule | Value |
|---|---|
| Path ids | UUID (`:id`, `:memberId`) |
| Pagination `page` | Integer ≥ 1, default 1 |
| Pagination `limit` | Integer 1–100, default 20 |
| `search` | Trimmed string, max 120 characters |
| `status` filter | One `DriverOperatorAssociationStatus` value |
| Dates | ISO 8601 strings (e.g. `2027-12-31T00:00:00Z`) |
| Contract document URL | Must come from `POST /upload` with `folder=association-contracts` |
| Reason (required) | Trimmed, 3–1000 characters |
| Reason (optional) | Trimmed, 3–1000 characters when sent |
| Note | Trimmed, max 1000 characters |
| Free-text message | Trimmed, max 500 characters |

Validation failures are `422`, not `400`. `400` is used for business-rule failures such as a
missing signed contract or an inconsistent transition.

---

## 2. Invite a Driver — `POST /operator/associations`

| Field | Required | Rule |
|---|---|---|
| `driverProfileId` | Yes | UUID of an existing Driver profile |
| `message` | No | Max 500 characters |
| `contractType` | No | `EMPLOYMENT`, `SERVICE_PROVISION`, `PARTNERSHIP`, `OTHER` |
| `contractReference` | No at invite | Max 120 characters; required once `contractStatus = SIGNED` |
| `contractStartDate` | No at invite | ISO date |
| `contractEndDate` | No | ISO date, must be after the start date |
| `contractDocumentUrl` | No at invite | URL from the `association-contracts` upload folder |
| `contractStatus` | No | `NOT_PROVIDED`, `DRAFT`, `PENDING_SIGNATURE`, `SIGNED`, `ACTIVE`, `EXPIRED`, `TERMINATED` |
| `contractSignedAt` | No | ISO date; set to now when `SIGNED` and omitted |

Business rules:

- The Operator must be `APPROVED`, have an IMT licence number and (if set) a non-expired licence.
- The Driver must exist, not be suspended, and have no live association.
- The Driver must have no open request with this Operator.
- Contract completeness is required before acceptance/activation, not necessarily at invitation.

---

## 3. Driver request — `POST /drivers/me/associations`

| Field | Required | Rule |
|---|---|---|
| `operatorId` | Yes | UUID of an `APPROVED`, licensed Operator |
| `message` | No | Max 500 characters |

Requires `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`; otherwise
`403 DRIVER_INITIATION_DISABLED`.

---

## 4. Driver actions

| Endpoint | Field | Rule |
|---|---|---|
| `…/:id/accept` | `consent` | Must be literally `true` |
| `…/:id/reject` | `reason` | Optional, 3–1000 characters |
| `…/:id/termination-request` | `reason` | Required, 3–1000 characters |
| `…/:id/termination-confirm` | `reason` | Optional, 3–1000 characters |
| `…/:id/termination-decline` | `reason` | Optional, 3–1000 characters |

`accept` also requires:

- status `INVITED` or `PENDING_ACCEPTANCE` (legacy `PENDING` accepted);
- a complete signed contract when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true`;
- an Operator that is `APPROVED` with an IMT licence number and a **future** `licenceExpiresAt`.

---

## 5. Operator actions

| Endpoint | Field | Rule |
|---|---|---|
| `…/:id/confirm` | `note` | Optional, max 1000 |
| `…/:id/reject` | `reason` | Required, 3–1000; allowed in `INVITED`, `PENDING_ACCEPTANCE` (cancels the invitation) or `PENDING_REVIEW` (rejects the request) |
| `…/:id/contract` | contract fields | At least one contract field; same date/URL rules as the invitation |
| `…/:id/contract` | `reason` | Optional, 3–1000 |
| `…/:id/suspend` | `reason` | Required, 3–1000 |
| `…/:id/reinstate` | `note` | Optional, max 1000 |
| `…/:id/termination-request` | `reason` | Required, 3–1000 |
| `…/:id/termination-confirm` | `reason` | Optional, 3–1000 |
| `…/:id/termination-decline` | `reason` | Optional, 3–1000 |

Contract update rules:

- Allowed only in `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`.
- `contractEndDate` must be after `contractStartDate`.
- `contractStatus = SIGNED` requires `contractReference`; `contractSignedAt` is set to now if
  omitted.
- Changing the contract after `driverConsentAt` is set clears consent and returns the association
  to `PENDING_ACCEPTANCE`.
- Once `ACTIVE`, the contract is immutable through this endpoint.

---

## 6. Fleet Manager permissions

`PATCH /operator/members/:memberId/permissions`

| Field | Rule |
|---|---|
| `memberId` | UUID of a membership under the caller's Operator |
| `permissions` | Array of `FleetManagerPermission`; unique; at most 7 values |

Valid values: `DRIVER_VIEW`, `DRIVER_INVITE`, `ASSOCIATION_REVIEW`, `ASSOCIATION_SUSPEND`,
`ASSOCIATION_REINSTATE`, `ASSOCIATION_TERMINATE`, `ASSOCIATION_TERMINATION_CONFIRM`.

The call replaces the whole array. `REMOVED` members cannot receive permissions. Only the
`TVDE_OPERATOR` owner may call it.

---

## 7. Admin actions

| Endpoint | Field | Rule |
|---|---|---|
| `…/:id/suspend` | `reason` | Required, 3–1000 |
| `…/:id/terminate` | `reason` | Required, 3–1000 |

Admin suspend applies to `ACTIVE`. Admin terminate applies to `ACTIVE`, `SUSPENDED` or
`TERMINATION_REQUESTED`.

---

## 8. Database and business invariants

These are enforced by the service and/or the database:

- One live association per Driver: `ACTIVE`, `SUSPENDED` or `TERMINATION_REQUESTED`.
- One open request per Driver+Operator: `INVITED`, `PENDING_ACCEPTANCE` or `PENDING_REVIEW`.
- `ACTIVE` requires `driverConsentAt` and `operatorApprovedAt`.
- `TERMINATION_REQUESTED` requires a request timestamp and a requesting party.
- A `SIGNED` contract requires a reference and a signing time.
- Association rows, history and Driver accounts are never deleted by the API.
- Vehicle assignment is separate from the association and is not edited by these endpoints.

---

## 9. Status and HTTP mapping

| Situation | HTTP | Code |
|---|---|---|
| Field/shape/date/URL invalid | 422 | `VALIDATION_ERROR` |
| Missing required contract at activation/acceptance | 400 | `ASSOCIATION_CONTRACT_REQUIRED` |
| Signed contract without reference, or bad dates in the service | 400 | `ASSOCIATION_CONTRACT_INVALID` |
| Wrong status for the action | 409 | `ASSOCIATION_INVALID_STATE` |
| Driver already live / open request exists | 409 | `ASSOCIATION_DUPLICATE` |
| Operator not approved / no licence / expired | 409 | `OPERATOR_NOT_ELIGIBLE` / `OPERATOR_LICENCE_*` |
| Missing Driver consent at activation | 409 | `ASSOCIATION_CONSENT_REQUIRED` |
| Driver-initiated flag off | 403 | `DRIVER_INITIATION_DISABLED` |
| Wrong role or missing Fleet Manager permission | 403 | `FORBIDDEN` |
| Association not found / other Operator | 404 | `NOT_FOUND` |

Full error explanations: [06 — Errors](./06-ERRORS.md).
