# Driver App: Associations and Contracts

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

An association connects one Driver to one TVDE Operator. It is separate from the vehicle assignment.

A Driver has at most **one live** association (`ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`) and
at most **one open request per Operator** (`INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`).

## 1. Browse approved Operators

### `GET /api/v1/drivers/me/available-operators`

Query: `search?`, `page?` (default 1), `limit?` (default 20, max 100).

Only Operators that are `APPROVED`, have an IMT licence number and a **future** licence expiry are
returned.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Available Operators retrieved successfully",
  "data": {
    "operators": [
      {
        "id": "o9b8...",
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
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

`relationshipStatus` is the Driver's live/open status with that Operator, or `null`.
`hasOpenRequest` is true for an open request with that Operator.

## 2. List and read associations

### `GET /api/v1/drivers/me/associations`

Query: `status?`, `page?` (default 1), `limit?` (default 20, max 100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver associations retrieved successfully",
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

Ordered by `updatedAt` descending.

### `GET /api/v1/drivers/me/associations/:id`

Returns `data.association` with `history[]` newest first. Another Driver's association is `404`.

The association object contains the Operator summary, contract, consent, suspension and termination
blocks. See the [folder README](README.md#4-the-association-object).

## 3. Request an association yourself

### `POST /api/v1/drivers/me/associations`

Requires `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`; otherwise `403 DRIVER_INITIATION_DISABLED`.

```json
{
  "operatorId": "o9b8...",
  "message": "I would like to join your fleet"
}
```

`operatorId` required. `message` optional, max 500. Creates `PENDING_REVIEW`. The Operator must
approve and provide the contract; the Driver then accepts before it becomes `ACTIVE`.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Association request submitted successfully",
  "data": {
    "association": {
      "id": "a1...",
      "status": "PENDING_REVIEW",
      "initiatedBy": "DRIVER",
      "contract": {
        "type": null,
        "reference": null,
        "startDate": null,
        "endDate": null,
        "documentUrl": null,
        "status": "NOT_PROVIDED",
        "signedAt": null,
        "version": 1
      }
    }
  }
}
```

## 4. Accept an invitation or final contract

### `PATCH /api/v1/drivers/me/associations/:id/accept`

```json
{ "consent": true }
```

`consent` must be literally `true`.

Behaviour:

- Operator-initiated invitation (`operatorApprovedAt` is null): `INVITED`/`PENDING_ACCEPTANCE` ->
  `PENDING_REVIEW`; the Operator must confirm.
- Driver-initiated request already approved by the Operator (`operatorApprovedAt` set):
  `PENDING_ACCEPTANCE` -> `ACTIVE` immediately.
- A signed contract is required when contract-on-activation is enabled (default **true**);
  otherwise `400 ASSOCIATION_CONTRACT_REQUIRED`.
- The Operator must be approved with a future IMT licence.
- A `409` means the state changed or the contract/consent is missing. A suspended or deactivated
  Driver account cannot accept/act on an association (`409 DRIVER_NOT_ELIGIBLE`); a deleted or
  non-Driver account is `404`.

`200` message:

- `Association accepted and activated successfully` when `ACTIVE`.
- `Association accepted. The Operator must confirm it before it becomes active` otherwise.

The response is `data.association` (detail + history).

## 5. Reject an invitation

### `PATCH /api/v1/drivers/me/associations/:id/reject`

```json
{ "reason": "Not interested" }
```

`reason` optional, 3–1000 characters when sent. Result `REJECTED`. The Operator is notified.

`200` message: `Association invitation rejected`.

## 6. Contract

The contract is visible in `association.contract`:

```json
{
  "type": "SERVICE_PROVISION",
  "reference": "CT-2026-001",
  "startDate": "2026-12-01T00:00:00.000Z",
  "endDate": null,
  "documentUrl": "https://files.example.com/association-contracts/contract.pdf",
  "status": "SIGNED",
  "signedAt": "2026-12-06T09:55:00.000Z",
  "version": 1
}
```

Contract statuses: `NOT_PROVIDED`, `DRAFT`, `PENDING_SIGNATURE`, `SIGNED`, `ACTIVE`, `EXPIRED`,
`TERMINATED`. Contract types: `EMPLOYMENT`, `SERVICE_PROVISION`, `PARTNERSHIP`, `OTHER`.

Activation requires a complete contract when the server flag is on:

- `contractType`
- `contractReference`
- `contractStartDate`
- `contractDocumentUrl`
- `contractStatus: SIGNED`
- `contractSignedAt`

If the Operator changes the contract after the Driver consented, the Driver must accept again and
`contractVersion` increments. The contract cannot be edited once the association is `ACTIVE`.

Open `contractDocumentUrl` directly; it is a public `association-contracts` upload URL.

## 7. Termination

### Request

`PATCH /api/v1/drivers/me/associations/:id/termination-request`

```json
{ "reason": "Moving to another Operator" }
```

`reason` required. If confirmation is required (default), status becomes `TERMINATION_REQUESTED`;
otherwise `TERMINATED` immediately.

### Confirm the Operator's request

`PATCH /api/v1/drivers/me/associations/:id/termination-confirm`

```json
{ "reason": "Accepted" }
```

Only the counterparty can confirm. The requesting party gets `403`. Result `TERMINATED`; the Driver
is switched offline and the Vehicle assignment with that Operator ends. Suspension has the same
effect, so refresh the assigned vehicle after either event.

### Decline the Operator's request

`PATCH /api/v1/drivers/me/associations/:id/termination-decline`

```json
{ "reason": "Please stay" }
```

Result returns to `ACTIVE`, or `SUSPENDED` if that was the previous state.

`200` message depends on whether the request completed or is waiting:
`Association terminated successfully` or `Termination request submitted. The Operator must confirm it`.

## 8. `operatorOperational`

`association.operatorOperational` is computed at request time. It is false when the Operator is not
`APPROVED`, has no licence number, or its licence is expired.

A stored `ACTIVE` association is not enough for dispatch. Always combine:

1. `association.status === "ACTIVE"`;
2. `operatorOperational === true`;
3. `GET /api/v1/drivers/me/eligibility` says `eligible`.

## 9. UI status guide

| Status | Driver can do |
|---|---|
| `INVITED` | Accept / reject |
| `PENDING_ACCEPTANCE` | Review contract, accept / reject |
| `PENDING_REVIEW` | Wait for Operator |
| `ACTIVE` | Request termination; view contract |
| `SUSPENDED` | Request termination; contact Operator |
| `TERMINATION_REQUESTED` | Confirm/decline only if the Operator requested it |
| `REJECTED` | Closed; wait for a new invitation |
| `TERMINATED` | Closed; history only |

## 10. Errors

| Status | `code` | Cause | UI |
|---|---|---|---|
| `403` | `DRIVER_INITIATION_DISABLED` | Driver requests are disabled | Hide request button |
| `403` | `FORBIDDEN` | Wrong role; requesting party tries to confirm its own termination | Show message |
| `404` | `NOT_FOUND` | Association not yours/missing | Reload |
| `409` | `ASSOCIATION_DUPLICATE` | Live association or open request | Show current association |
| `409` | `ASSOCIATION_INVALID_STATE` | Action not allowed from current status | Reload |
| `409` | `ASSOCIATION_CONSENT_REQUIRED` | Operator confirmed before Driver consent | Accept first |
| `400` | `ASSOCIATION_CONTRACT_REQUIRED` | Contract incomplete at activation | Show missing contract fields |
| `409` | `OPERATOR_NOT_ELIGIBLE` / `OPERATOR_LICENCE_EXPIRED` | Operator not approved/expired | Contact Operator/support |
| `422` | `VALIDATION_ERROR` | Missing consent/reason, bad body | Map fields |
