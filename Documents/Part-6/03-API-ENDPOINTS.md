# Part 6 — API Endpoints

All routes are under `/api/v1`. Every route requires a Bearer access token:

```http
Authorization: Bearer <accessToken>
Content-Type: application/json
```

Responses use the platform envelope:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "...",
  "data": {},
  "meta": { "page": 1, "limit": 20, "total": 3, "totalPage": 1 }
}
```

`meta` is present only on paginated lists. Errors use:
`{ success, statusCode, message, code, errorSources }` — see [06 — Errors](./06-ERRORS.md).

---

## 1. The association object

List endpoints return a summary; detail endpoints also return `history`.

```json
{
  "id": "f3d9…",
  "driverProfileId": "d1a2…",
  "tvdeOperatorId": "o9b8…",
  "status": "ACTIVE",
  "initiatedBy": "OPERATOR",
  "requestedById": "u1…",
  "requestedAt": "2026-12-06T10:00:00.000Z",

  "driverConsentAt": "2026-12-06T10:05:00.000Z",
  "operatorApprovedAt": "2026-12-06T10:10:00.000Z",
  "operatorApprovedById": "u2…",
  "activatedAt": "2026-12-06T10:10:00.000Z",

  "suspendedAt": null,
  "suspendedById": null,
  "suspensionReason": null,
  "previousStatus": null,

  "rejectedAt": null,
  "rejectionReason": null,

  "contractType": "SERVICE_PROVISION",
  "contractReference": "CT-2026-001",
  "contractStartDate": "2026-12-01T00:00:00.000Z",
  "contractEndDate": null,
  "contractDocumentUrl": "http://…/association-contracts/contract.pdf",
  "contractStatus": "SIGNED",
  "contractSignedAt": "2026-12-06T09:55:00.000Z",
  "contractVersion": 1,

  "terminationRequestedAt": null,
  "terminationRequestedByParty": null,
  "terminationRequestReason": null,
  "terminationConfirmedAt": null,
  "terminationRejectedAt": null,
  "terminationRejectionReason": null,

  "terminatedAt": null,
  "terminatedById": null,
  "terminationReason": null,

  "createdAt": "2026-12-06T10:00:00.000Z",
  "updatedAt": "2026-12-06T10:10:00.000Z",

  "driver": {
    "id": "d1a2…",
    "licenseNumber": "DL-123456",
    "kycStatus": "APPROVED",
    "isAvailable": false,
    "user": {
      "id": "u3…",
      "firstName": "Ana",
      "lastName": "Silva",
      "email": "ana@example.com",
      "phone": "+351…",
      "profilePicture": null
    }
  },

  "operator": {
    "id": "o9b8…",
    "userId": "u4…",
    "tradingName": "Deligo Urban",
    "legalCompanyName": "Deligo Urban Lda",
    "status": "APPROVED",
    "imtLicenceNumber": "IMT-123",
    "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
    "photoUrl": null,
    "city": "Lisboa",
    "contactEmail": "ops@deligo.test",
    "contactPhone": "+351…"
  },

  "operatorOperational": true,

  "contract": {
    "type": "SERVICE_PROVISION",
    "reference": "CT-2026-001",
    "startDate": "2026-12-01T00:00:00.000Z",
    "endDate": null,
    "documentUrl": "http://…",
    "status": "SIGNED",
    "signedAt": "2026-12-06T09:55:00.000Z",
    "version": 1
  },
  "consent": {
    "driverConsentAt": "2026-12-06T10:05:00.000Z",
    "operatorApprovedAt": "2026-12-06T10:10:00.000Z",
    "activatedAt": "2026-12-06T10:10:00.000Z"
  },
  "suspension": { "suspendedAt": null, "reason": null, "previousStatus": null },
  "termination": {
    "requestedAt": null,
    "requestedByParty": null,
    "requestReason": null,
    "confirmedAt": null,
    "rejectedAt": null,
    "rejectionReason": null,
    "terminatedAt": null,
    "reason": null
  }
}
```

`operatorOperational` is computed at request time. It is `false` when the Operator is not
`APPROVED` or its IMT licence is missing/expired. The stored association status does not change on
its own; use `operatorOperational` plus the eligibility endpoint to decide whether to show the
Driver as able to work.

### History entry (detail endpoints)

```json
{
  "id": "h1…",
  "action": "CONFIRMED",
  "fromStatus": "PENDING_REVIEW",
  "toStatus": "ACTIVE",
  "actorRole": "FLEET_MANAGER",
  "reason": null,
  "metadata": null,
  "createdAt": "2026-12-06T10:10:00.000Z",
  "actor": { "id": "u2…", "firstName": "Rui", "lastName": "Costa", "email": "rui@…" }
}
```

Actions: `REQUESTED`, `INVITED`, `NOTIFICATION_SENT`, `ACCEPTED`, `REJECTED`,
`OPERATOR_APPROVED`, `CONFIRMED`, `CONTRACT_UPDATED`, `SUSPENDED`, `REINSTATED`,
`TERMINATION_REQUESTED`, `TERMINATION_CONFIRMED`, `TERMINATION_DECLINED`, `TERMINATED`,
`EXPIRED`.

---

## 2. Driver endpoints

Role: `DRIVER`. A Driver can only see and act on their own associations.

| Method | Path | Purpose |
|---|---|---|
| GET | `/drivers/me/available-operators` | Approved, licensed Operators to request |
| GET | `/drivers/me/associations` | My associations (current and history) |
| GET | `/drivers/me/associations/:id` | One association + history |
| POST | `/drivers/me/associations` | Request an association (feature flag) |
| PATCH | `/drivers/me/associations/:id/accept` | Accept an invitation / final contract |
| PATCH | `/drivers/me/associations/:id/reject` | Reject an invitation |
| PATCH | `/drivers/me/associations/:id/termination-request` | Request termination |
| PATCH | `/drivers/me/associations/:id/termination-confirm` | Confirm Operator's termination request |
| PATCH | `/drivers/me/associations/:id/termination-decline` | Decline Operator's termination request |

### GET `/drivers/me/available-operators`

Query: `search?`, `page?` (default 1), `limit?` (default 20, max 100).

Only Operators that are `APPROVED`, have an IMT licence number and a **future** licence expiry
date are returned.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Available Operators retrieved successfully",
  "data": {
    "operators": [
      {
        "id": "o9b8…",
        "tradingName": "Deligo Urban",
        "legalCompanyName": "Deligo Urban Lda",
        "city": "Lisboa",
        "photoUrl": null,
        "imtLicenceNumber": "IMT-123",
        "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
        "relationshipStatus": null,
        "hasOpenRequest": false
      }
    ],
    "total": 1
  }
}
```

`relationshipStatus` is the Driver's live/open status with that Operator, if any.

### GET `/drivers/me/associations`

Query: `status?` (one enum value), `page?`, `limit?`.

### GET `/drivers/me/associations/:id`

Returns `data.association` with history.

### POST `/drivers/me/associations` — feature flag

Requires `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`. Otherwise `403 DRIVER_INITIATION_DISABLED`.

```json
{ "operatorId": "o9b8…", "message": "I would like to join your fleet" }
```

Creates a `PENDING_REVIEW` request. The Operator must approve and provide the contract; the Driver
then accepts it before the association becomes `ACTIVE`.

### PATCH `/drivers/me/associations/:id/accept`

```json
{ "consent": true }
```

`consent` must be exactly `true` (explicit consent). Behaviour:

- Operator-initiated invitation → `PENDING_REVIEW` (Operator must confirm).
- Driver-initiated request already approved by the Operator → `ACTIVE` immediately.
- A signed contract is required when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true`;
  otherwise `400 ASSOCIATION_CONTRACT_REQUIRED`.

`200` message differs depending on the resulting status.

### PATCH `/drivers/me/associations/:id/reject`

```json
{ "reason": "Not interested" }
```

`reason` is optional (3–1000 characters when sent). Result: `REJECTED`.

### PATCH `/drivers/me/associations/:id/termination-request`

```json
{ "reason": "Moving to another Operator" }
```

`reason` is required. If `ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION=true` the status becomes
`TERMINATION_REQUESTED`; otherwise `TERMINATED` immediately.

### PATCH `/drivers/me/associations/:id/termination-confirm`

Declines are symmetric. Body: `{ "reason": "…" }` (optional). Only the counterparty of the
request can confirm/decline; the requesting party gets `403`.

---

## 3. Operator / Fleet Manager endpoints

Roles: `TVDE_OPERATOR` or `FLEET_MANAGER`. A Fleet Manager needs the permission shown.

| Method | Path | Permission |
|---|---|---|
| GET | `/operator/drivers` | `DRIVER_VIEW` |
| GET | `/operator/associations` | `DRIVER_VIEW` |
| GET | `/operator/associations/:id` | `DRIVER_VIEW` |
| POST | `/operator/associations` | `DRIVER_INVITE` |
| PATCH | `/operator/associations/:id/contract` | `DRIVER_INVITE` or `ASSOCIATION_REVIEW` |
| PATCH | `/operator/associations/:id/confirm` | `ASSOCIATION_REVIEW` |
| PATCH | `/operator/associations/:id/reject` (reject or cancel) | `ASSOCIATION_REVIEW` |
| PATCH | `/operator/associations/:id/suspend` | `ASSOCIATION_SUSPEND` |
| PATCH | `/operator/associations/:id/reinstate` | `ASSOCIATION_REINSTATE` |
| PATCH | `/operator/associations/:id/termination-request` | `ASSOCIATION_TERMINATE` |
| PATCH | `/operator/associations/:id/termination-confirm` | `ASSOCIATION_TERMINATION_CONFIRM` |
| PATCH | `/operator/associations/:id/termination-decline` | `ASSOCIATION_TERMINATION_CONFIRM` |
| GET | `/operator/members` | owner only (`TVDE_OPERATOR`) |
| PATCH | `/operator/members/:memberId/permissions` | owner only (`TVDE_OPERATOR`) |

The Operator owner always has every permission. Every query is scoped to the actor's Operator;
another Operator's IDs answer `404`.

### GET `/operator/drivers`

Query: `search?` (name, email, phone, licence number), `page?`, `limit?`.

```json
{
  "drivers": [
    {
      "id": "d1a2…",
      "licenseNumber": "DL-123456",
      "kycStatus": "APPROVED",
      "isAvailable": true,
      "user": { "id": "u3…", "firstName": "Ana", "lastName": "Silva", "email": "…", "phone": "…", "profilePicture": null, "status": "ACTIVE" },
      "latestAssociation": { "id": "a1…", "status": "ACTIVE", "updatedAt": "…" },
      "availableForInvitation": false
    }
  ],
  "total": 1
}
```

`availableForInvitation` is `false` when the Driver already has a live association (with any
Operator) or an open request with this Operator.

### POST `/operator/associations` — invite

```json
{
  "driverProfileId": "d1a2…",
  "message": "Welcome to the fleet",
  "contractType": "SERVICE_PROVISION",
  "contractReference": "CT-2026-001",
  "contractStartDate": "2026-12-01T00:00:00Z",
  "contractEndDate": null,
  "contractDocumentUrl": "http://localhost:9001/deligo-ride-sharing/association-contracts/contract.pdf",
  "contractStatus": "SIGNED",
  "contractSignedAt": "2026-12-06T09:55:00Z"
}
```

- Contract fields are optional at invitation, but a Driver cannot accept until the contract is
  complete when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true`.
- Contract documents are uploaded through `POST /upload` with `folder=association-contracts`, then
  the returned URL is sent here.
- Result: `201`, association status `PENDING_ACCEPTANCE` (after the notification is stored),
  `INVITED` only if notification storage failed.

### PATCH `/operator/associations/:id/contract`

Send any subset of contract fields plus an optional `reason`. Changing the contract after the
Driver consented resets `driverConsentAt`, returns the association to `PENDING_ACCEPTANCE`, and
increments `contractVersion`. The Driver is notified to accept again. Contracts cannot be edited
once the association is `ACTIVE`.

### PATCH `/operator/associations/:id/confirm`

Body: `{ "note": "…" }` (optional).

- Operator-initiated (Driver already consented) → `ACTIVE`.
- Driver-initiated (no consent yet) → `OPERATOR_APPROVED`, status `PENDING_ACCEPTANCE`; the Driver
  then accepts the final contract and it becomes `ACTIVE`.

Activation checks: Operator `APPROVED`, IMT licence number present, licence expiry in the future,
Driver consent present, contract complete (when required), no other live association.

### PATCH `/operator/associations/:id/reject`

Body: `{ "reason": "Documents incomplete" }` (required). Result: `REJECTED`.

- In `INVITED`/`PENDING_ACCEPTANCE` this **cancels an invitation** before the Driver responds.
- In `PENDING_REVIEW` this rejects the request after Driver acceptance.
- The Driver is notified either way; a new invitation can be sent later.

### PATCH `/operator/associations/:id/suspend`

Body: `{ "reason": "Contract review" }` (required). Only `ACTIVE` → `SUSPENDED`. The Driver is
switched offline. `operatorOperational` is independent of this.

### PATCH `/operator/associations/:id/reinstate`

Body: `{ "note": "…" }` (optional). Only `SUSPENDED` → `ACTIVE`. Re-validates the Operator's
licence.

### PATCH `/operator/associations/:id/termination-request`

Body: `{ "reason": "Fleet downsizing" }` (required). `ACTIVE`/`SUSPENDED` →
`TERMINATION_REQUESTED` (or `TERMINATED` when confirmation is disabled).

### PATCH `/operator/associations/:id/termination-confirm` / `termination-decline`

Only the counterparty can act. Body reason is optional.

### GET `/operator/members`

Owner only. Returns memberships (including historical `REMOVED` rows) with `permissions`.

### PATCH `/operator/members/:memberId/permissions`

Owner only. Replaces the permission set:

```json
{ "permissions": ["DRIVER_VIEW", "DRIVER_INVITE", "ASSOCIATION_REVIEW"] }
```

---

## 4. Admin endpoints

Role: `ADMIN` (and `SUPER_ADMIN`). Admins can view and force-suspend/force-terminate. They cannot
approve or confirm associations on the Operator's behalf.

| Method | Path | Purpose |
|---|---|---|
| GET | `/associations` | Global list |
| GET | `/associations/:id` | Detail + history |
| PATCH | `/associations/:id/suspend` | Force-suspend an `ACTIVE` association |
| PATCH | `/associations/:id/terminate` | Force-terminate a live association |

### GET `/associations`

Query: `status?`, `search?` (Driver name/email/phone/licence or Operator name/IMT), `operatorId?`,
`driverProfileId?`, `page?`, `limit?`.

### PATCH `/associations/:id/suspend`

Body: `{ "reason": "Compliance check" }` (required). Only `ACTIVE`.

### PATCH `/associations/:id/terminate`

Body: `{ "reason": "Compliance decision" }` (required). Allowed from `ACTIVE`, `SUSPENDED` and
`TERMINATION_REQUESTED`. Result: `TERMINATED`.

---

## 5. Status reference for clients

| Status | Driver can act | Operator can act | Meaning |
|---|---|---|---|
| `INVITED` | Accept / reject | View, cancel | Invitation created; notification not yet stored (transient). |
| `PENDING_ACCEPTANCE` | Accept / reject | View, update contract, cancel | Waiting for Driver consent. |
| `PENDING_REVIEW` | View | Confirm / reject / update contract | Waiting for Operator review (or Driver acceptance of an approved request). |
| `ACTIVE` | Request termination | Suspend / request termination | Operational. |
| `SUSPENDED` | Request termination | Reinstate / request termination | Temporarily disabled. |
| `TERMINATION_REQUESTED` | Confirm/decline if Operator requested | Confirm/decline if Driver requested | Awaiting counterparty confirmation. |
| `REJECTED` | — | — | Closed. A new invitation can be created. |
| `TERMINATED` | — | — | Closed. History remains. |

A Driver has at most **one live** association (`ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`) and
at most **one open request per Operator** (`INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`).

---

## 6. Pagination

Lists accept `page` (≥ 1) and `limit` (1–100). `meta`:

```json
{ "page": 1, "limit": 20, "total": 42, "totalPage": 3 }
```

---

## 7. Supporting endpoint — IMT licence dates

`PATCH /operator/licence` — `TVDE_OPERATOR` only. This is the onboarding/renewal endpoint that makes
association activation possible after approval. Save the IMT licence **number** first in
`PATCH /operator/onboarding/business`; that route deliberately ignores `licenceIssuedAt` /
`licenceExpiresAt`, which must be sent here.

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z"
}
```

- `licenceExpiresAt` required, future, and after `licenceIssuedAt`.
- `licenceIssuedAt` optional; omitted keeps the stored value; cannot be in the future.
- Requires an existing `imtLicenceNumber`.
- `200` returns the flat `TvdeOperator` row.
- Errors: `400` (no licence number / bad ordering), `404` (no Operator profile), `422` validation.
- Full details: [TVDE Operator panel: sign-up and onboarding](<../../Implementation guide for frontend/02-registration-and-approval/tvde-operator-panel-signup-and-onboarding.md>).

Field-level rules are in [08 — Validation Rules](./08-VALIDATION.md). The Postman requests are in
[09 — Postman Collection](./09-POSTMAN.md).
