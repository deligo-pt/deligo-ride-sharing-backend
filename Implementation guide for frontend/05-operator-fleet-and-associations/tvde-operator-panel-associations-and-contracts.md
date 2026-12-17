# TVDE Operator Panel: Associations and Contracts

For the Operator panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The Operator owner has every permission. A Fleet Manager needs the permission shown.

A Fleet Manager of several Operators also sends `X-Operator-Id: <TvdeOperator id>` on these requests,
otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

## 1. Find a Driver and invite

This invites a Driver who is already on the platform with an `ACTIVE` Driver account. To bring in
someone new by email, send a [Driver invitation](driver-invitations.md) first.

### `GET /api/v1/operator/drivers`

Permission: `DRIVER_VIEW`.

Query: `search?` (name, email, phone, licence number), `page?` (default 1), `limit?` (default 20, max
100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Drivers retrieved successfully",
  "data": {
    "drivers": [
      {
        "id": "d1...",
        "licenseNumber": "DL-123456",
        "kycStatus": "APPROVED",
        "isAvailable": false,
        "user": {
          "id": "u3...",
          "firstName": "Ana",
          "lastName": "Silva",
          "email": "ana@example.com",
          "phone": null,
          "profilePicture": null,
          "status": "ACTIVE"
        },
        "latestAssociation": {
          "id": "a1...",
          "status": "ACTIVE",
          "updatedAt": "2026-12-06T10:10:00.000Z"
        },
        "availableForInvitation": false
      }
    ],
    "total": 1
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

`availableForInvitation` is false when the Driver has a live association with any Operator or an open
request with this Operator. Only invite when it is true.

### `POST /api/v1/operator/associations`

Permission: `DRIVER_INVITE`.

```json
{
  "driverProfileId": "d1...",
  "message": "Welcome to the fleet",
  "contractType": "SERVICE_PROVISION",
  "contractReference": "CT-2026-001",
  "contractStartDate": "2026-12-01T00:00:00Z",
  "contractEndDate": null,
  "contractDocumentUrl": "https://files.example.com/association-contracts/contract.pdf",
  "contractStatus": "SIGNED",
  "contractSignedAt": "2026-12-06T09:55:00Z"
}
```

| Field | Required | Rule |
|---|---|---|
| `driverProfileId` | Yes | UUID of an existing Driver |
| `message` | No | Max 500 characters |
| `contractType` | No at invite | `EMPLOYMENT`, `SERVICE_PROVISION`, `PARTNERSHIP`, `OTHER` |
| `contractReference` | No at invite | Max 120; required once `contractStatus` is `SIGNED` |
| `contractStartDate` | No | ISO date |
| `contractEndDate` | No | ISO date; after start |
| `contractDocumentUrl` | No | URL from `POST /upload` with `folder=association-contracts` |
| `contractStatus` | No | `NOT_PROVIDED`, `DRAFT`, `PENDING_SIGNATURE`, `SIGNED`, `ACTIVE`, `EXPIRED`, `TERMINATED` |
| `contractSignedAt` | No | ISO date; set to now when `SIGNED` and omitted |

Business rules:

- Operator must be `APPROVED`, have a licence number, and not have an expired licence.
- Driver must exist, be a Driver, not be suspended, and have no live/open conflict.
- The invitation is created `INVITED`; after the in-app notification is stored it becomes
  `PENDING_ACCEPTANCE`. If notification storage fails it stays `INVITED` (transient/investigate).
- Contract completeness is required before activation, not necessarily at invite.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Driver association invitation sent successfully",
  "data": {
    "association": {
      "id": "a1...",
      "driverProfileId": "d1...",
      "tvdeOperatorId": "o9b8...",
      "status": "PENDING_ACCEPTANCE",
      "initiatedBy": "OPERATOR",
      "contract": {
        "type": "SERVICE_PROVISION",
        "reference": "CT-2026-001",
        "startDate": "2026-12-01T00:00:00.000Z",
        "endDate": null,
        "documentUrl": "https://files.example.com/association-contracts/contract.pdf",
        "status": "SIGNED",
        "signedAt": "2026-12-06T09:55:00.000Z",
        "version": 1
      }
    }
  }
}
```

The full association object is in the [folder README](README.md#4-the-association-object).

## 2. List and inspect

| Method | Path | Query/notes |
|---|---|---|
| GET | `/api/v1/operator/associations` | `status?`, `search?`, `page?`, `limit?` |
| GET | `/api/v1/operator/associations/:id` | Detail + history; another Operator is `404` |

Permissions: `DRIVER_VIEW`.

List response:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Operator associations retrieved successfully",
  "data": {
    "associations": [],
    "total": 0
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 0,
    "totalPage": 1
  }
}
```

Detail returns `data.association` with `history[]` newest first. History actions: `REQUESTED`,
`INVITED`, `NOTIFICATION_SENT`, `ACCEPTED`, `REJECTED`, `OPERATOR_APPROVED`, `CONFIRMED`,
`CONTRACT_UPDATED`, `SUSPENDED`, `REINSTATED`, `TERMINATION_REQUESTED`, `TERMINATION_CONFIRMED`,
`TERMINATION_DECLINED`, `TERMINATED`, `EXPIRED`.

## 3. Confirm a pending association

### `PATCH /api/v1/operator/associations/:id/confirm`

Permission: `ASSOCIATION_REVIEW`.

```json
{ "note": "Documents checked" }
```

`note` is optional, max 1000 characters.

Behaviour:

- Operator-initiated, Driver already consented: `PENDING_REVIEW` -> `ACTIVE`.
- Driver-initiated, no Driver consent yet: `PENDING_REVIEW` -> `PENDING_ACCEPTANCE`, with
  `operatorApprovedAt` set; the Driver must accept the final contract.
- Activation re-checks the Operator is approved with a future licence and the contract is complete.
- `409` when the contract or consent is missing, or the state changed.

`200` message:

- `Association confirmed and activated successfully` when `ACTIVE`.
- `Association approved. The Driver must accept the final contract before it becomes active`
  otherwise.

## 4. Reject or cancel

### `PATCH /api/v1/operator/associations/:id/reject`

Permission: `ASSOCIATION_REVIEW`.

```json
{ "reason": "Documents are incomplete" }
```

`reason` is required, 3–1000 characters.

Behaviour:

- `INVITED` / `PENDING_ACCEPTANCE`: cancels the invitation.
- `PENDING_REVIEW`: rejects the Driver request after acceptance.
- Result: `REJECTED`. The Driver is notified. A new invitation can be sent later.

`200` message: `Association rejected successfully`.

## 5. Contract update

### `PATCH /api/v1/operator/associations/:id/contract`

Permission: `DRIVER_INVITE` or `ASSOCIATION_REVIEW`.

Send any subset of contract fields plus an optional `reason`:

```json
{
  "contractType": "SERVICE_PROVISION",
  "contractReference": "CT-2026-002",
  "contractStartDate": "2026-12-15T00:00:00Z",
  "contractEndDate": "2027-12-14T00:00:00Z",
  "contractDocumentUrl": "https://files.example.com/association-contracts/v2.pdf",
  "contractStatus": "SIGNED",
  "contractSignedAt": "2026-12-10T10:00:00Z",
  "reason": "Updated contract terms"
}
```

Rules:

- Editable only in `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`.
- Cannot edit once `ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`, `REJECTED` or `TERMINATED`.
- A signed contract needs a reference.
- `contractEndDate` must be after `contractStartDate`.
- Every update increments `contractVersion`.
- If the Driver had already consented, the consent is reset, the status returns to
  `PENDING_ACCEPTANCE`, and the Driver must accept the new version.
- The Driver is notified if consent was reset.

`200` returns the association detail.

## 6. Suspend and reinstate

### `PATCH /api/v1/operator/associations/:id/suspend`

Permission: `ASSOCIATION_SUSPEND`.

```json
{ "reason": "Compliance review" }
```

Only `ACTIVE` -> `SUSPENDED`. Sets `suspendedAt`, `suspendedById`, `suspensionReason`, switches the
Driver offline and notifies the Driver. It also terminates the Driver's Vehicle assignment with you,
so warn before confirming. `200`.

### `PATCH /api/v1/operator/associations/:id/reinstate`

Permission: `ASSOCIATION_REINSTATE`.

```json
{ "note": "Review cleared" }
```

Only `SUSPENDED` -> `ACTIVE` (or back to `TERMINATION_REQUESTED` if that was the previous state).
Re-checks the Operator is approved with a future licence. `200`. The Driver is not automatically put
online, and the assignment closed by the suspension is not restored: create a new one.

## 7. Termination

### Request

`PATCH /api/v1/operator/associations/:id/termination-request`

Permission: `ASSOCIATION_TERMINATE`.

```json
{ "reason": "Fleet downsizing" }
```

`reason` required, 3–1000 characters. Allowed from `ACTIVE` or `SUSPENDED`.

- If confirmation is required (default): status -> `TERMINATION_REQUESTED`.
- If confirmation is disabled: status -> `TERMINATED` immediately.
- The Driver is notified.
- The response message changes accordingly.

### Confirm

`PATCH /api/v1/operator/associations/:id/termination-confirm`

Permission: `ASSOCIATION_TERMINATION_CONFIRM`.

```json
{ "reason": "Accepted" }
```

Only the counterparty can confirm. The requesting party gets `403`. Status -> `TERMINATED`; Driver
offline; both parties notified.

### Decline

`PATCH /api/v1/operator/associations/:id/termination-decline`

Permission: `ASSOCIATION_TERMINATION_CONFIRM`.

```json
{ "reason": "Please stay" }
```

Only the counterparty can decline. Status returns to `ACTIVE`, or `SUSPENDED` if that was the
previous state. The association remains in force.

## 8. Invitation/request flows

### Operator invites

```text
Operator creates INVITED
  -> notification stored -> PENDING_ACCEPTANCE
  -> Driver accepts -> PENDING_REVIEW
  -> Operator confirms -> ACTIVE
```

### Driver requests

```text
Driver POSTs a request -> PENDING_REVIEW
  -> Operator confirms (operatorApprovedAt set) -> PENDING_ACCEPTANCE
  -> Driver accepts -> ACTIVE
```

The Driver-initiated flow requires `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`.

## 9. UI rules

- Only show **Invite** when `availableForInvitation` is true.
- Show **Confirm** only for `PENDING_REVIEW`; **Suspend** only for `ACTIVE`; **Reinstate** only for
  `SUSPENDED`; **Terminate** only for `ACTIVE`/`SUSPENDED`.
- Show the contract version and `contractStatus` on the detail screen.
- Do not treat a pending association as operational. Only `ACTIVE` plus `operatorOperational` is
  operational.
- After suspend/terminate, the Driver is switched offline by the server and the Vehicle assignment is
  terminated. Refresh the assignment list.
