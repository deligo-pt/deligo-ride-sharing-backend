# Admin Panel: Vehicle Review and Lifecycle

For the Admin and Super Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Admins approve or reject vehicles, review current documents, and manage suspension/deactivation.
Admin routes do not use Fleet Manager permissions.

## Permissions

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /vehicles`, `GET /vehicles/:id` | `admin:vehicle:view` | none |
| `GET /vehicles/:id/documents/:documentId/download-url?reason=` | `admin:vehicle-document:download` | `SENSITIVE_DATA_ACCESS` |
| All `PATCH /vehicles/...` routes (review, document review, suspend, deactivate, reinstate, reactivate) | `admin:vehicle-document:verify` | none |

## 1. Global list

### `GET /api/v1/vehicles`

Query:

| Field | Rules |
|---|---|
| `status` | `DRAFT`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `EXPIRED`, `SUSPENDED`, `DEACTIVATED` |
| `search` | Plate, VIN, make, model, registration number; max 120 |
| `operatorId` | UUID |
| `page` | ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicles retrieved successfully",
  "data": [],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 0,
    "totalPage": 1
  }
}
```

`data` is an array. Expiry is synchronised before the read.

## 2. Detail

### `GET /api/v1/vehicles/:id`

`200` returns the vehicle plus `documents` (all versions), `currentDocuments` and `history`
(newest first). Another Operator's vehicle is visible to Admin (global), so no scope error.

Vehicle documents are private. The `fileUrl` and `...DocumentUrl` fields hold storage keys, **not
links**. To open a file:

### `GET /api/v1/vehicles/:id/documents/:documentId/download-url?reason=...`

`reason` is required (3 to 500 characters) and is written to the audit log. `200`:
`data: { url, expiresAt }`. The link is short-lived: request it on click, open it unchanged, do not
store it. Needs `admin:vehicle-document:download` and a step-up token with scope
`SENSITIVE_DATA_ACCESS` in `X-Step-Up-Token` ([step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)). `409 LEGACY_FILE` means an older row that holds a
public URL: open that URL. At most 60 links a minute.

## 3. Review a document

### `PATCH /api/v1/vehicles/:id/documents/:documentId/review`

Only a **current** document can be reviewed, and only while the vehicle is `PENDING_REVIEW`.

```json
{
  "status": "VERIFIED"
}
```

```json
{
  "status": "REJECTED",
  "reason": "The policy number is unreadable"
}
```

Allowed statuses: `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`.
`reason` required for `REJECTED` and `RESUBMISSION_REQUIRED`, 3–1000.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle document reviewed successfully",
  "data": {
    "document": {
      "id": "doc1...",
      "category": "INSURANCE_CERTIFICATE",
      "status": "VERIFIED",
      "isCurrent": true,
      "isExpired": false,
      "reviewedAt": "2026-12-10T10:00:00.000Z",
      "rejectionReason": null
    },
    "vehicleStatus": "PENDING_REVIEW"
  }
}
```

Rules:

- Reviewing a superseded document is `400 VEHICLE_DOCUMENT_NOT_CURRENT`.
- Reviewing while not `PENDING_REVIEW` is `400 VEHICLE_INVALID_STATE`.
- Same status is `400`.
- Verifying an expired document is `400 VEHICLE_DOCUMENT_EXPIRED`.
- The vehicle status does not change automatically; approve/reject it separately.
- Rejecting notifies the Operator owner (not the Driver).

## 4. Approve or reject the vehicle

### `PATCH /api/v1/vehicles/:id/review`

```json
{ "decision": "APPROVED" }
```

```json
{
  "decision": "REJECTED",
  "reason": "The insurance certificate does not match the plate"
}
```

`decision` required. `approvalStatus` is a legacy alias. `reason` required for rejection; `adminNote`
is a legacy alias. 3–1000 characters.

Only `PENDING_REVIEW` can be reviewed.

### Approve requirements

1. Vehicle belongs to an Operator (`VEHICLE_OPERATOR_REQUIRED`).
2. Operator is `APPROVED` (`VEHICLE_OPERATOR_NOT_APPROVED`).
3. Required fields/dates are complete and future.
4. Every current mandatory document is `VERIFIED` and not expired.
5. TVDE registration evidence is present and verified (mandatory for every Vehicle).

Result `APPROVED`. Notifies the Operator owner and the currently assigned Driver (if any). History
`APPROVED`.

### Reject

Reason required. Result `REJECTED`; `rejectionReason` and `adminNote` are stored. Notifies both
parties. History `REJECTED`.

`200` returns the full vehicle detail.

## 5. Suspend

### `PATCH /api/v1/vehicles/:id/suspend`

```json
{ "reason": "Compliance review" }
```

Only `APPROVED` -> `SUSPENDED`. Reason required. Driver is notified. `200`.

## 6. Deactivate

### `PATCH /api/v1/vehicles/:id/deactivate`

```json
{ "reason": "Retired from fleet" }
```

Allowed from `PENDING_REVIEW`, `APPROVED`, `SUSPENDED`, `EXPIRED`. Result `DEACTIVATED`. `200`.

## 7. Reinstate a suspended vehicle

### `PATCH /api/v1/vehicles/:id/reinstate`

Admin only.

```json
{ "note": "Compliance issue resolved" }
```

Only `SUSPENDED` -> `APPROVED`. Requires the Operator to be `APPROVED` and all mandatory documents
verified and valid. `200`.

## 8. Reactivate a deactivated vehicle

### `PATCH /api/v1/vehicles/:id/reactivate`

Admin only.

```json
{ "note": "Vehicle returning to service" }
```

Only `DEACTIVATED` -> `PENDING_REVIEW`. The vehicle must pass review again. `200`.

## 9. Status rules

| Current | Allowed next |
|---|---|
| `DRAFT` | `PENDING_REVIEW` (submit) |
| `PENDING_REVIEW` | `APPROVED`, `REJECTED`, `DEACTIVATED` |
| `APPROVED` | `SUSPENDED`, `DEACTIVATED`, `EXPIRED` (auto), `PENDING_REVIEW` (edit/doc) |
| `REJECTED` | `PENDING_REVIEW` (resubmit), `DEACTIVATED`? No; edit then submit |
| `EXPIRED` | `PENDING_REVIEW` (resubmit), `DEACTIVATED` |
| `SUSPENDED` | `APPROVED` (reinstate), `DEACTIVATED` |
| `DEACTIVATED` | `PENDING_REVIEW` (reactivate) |

## 10. Expiry

A vehicle becomes `EXPIRED` automatically when a current mandatory document or a mandatory vehicle
date lapses. The Admin does not need to press a button. The list/detail endpoints synchronise it.

## 11. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `VEHICLE_INVALID_STATE` | Action not allowed for current status |
| `400` | `VEHICLE_DOCUMENT_NOT_CURRENT` | Reviewing a superseded document |
| `400` | `VEHICLE_DOCUMENT_EXPIRED` | Verifying an expired document |
| `400` | `VEHICLE_NOT_COMPLIANT` | Approving without all mandatory documents verified |
| `400` | `VEHICLE_OPERATOR_REQUIRED` | Vehicle has no Operator |
| `400` | `VEHICLE_OPERATOR_NOT_APPROVED` | Operator not approved |
| `400` | `VEHICLE_REJECTION_REASON_REQUIRED` | Rejecting without reason |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without the permission |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Download link without a valid step-up token |
| `404` | `NOT_FOUND` | Vehicle/document missing |
| `409` | `LEGACY_FILE` | Private link requested for an old public-URL file |
| `422` | `VALIDATION_ERROR` | Bad body/id/reason |
