# Admin Panel: Association Oversight

For the Admin and Super Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Admins can inspect every association, force-suspend an active one and force-terminate a live one.
They **cannot** approve or confirm an association on the Operator's behalf.

## 1. Global list

### `GET /api/v1/associations`

Query:

| Field | Rules |
|---|---|
| `status` | One `DriverOperatorAssociationStatus` |
| `search` | Driver name/email/phone/licence number, or Operator trading/legal name/IMT number; max 120 |
| `operatorId` | UUID |
| `driverProfileId` | UUID |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Associations retrieved successfully",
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

Each item is the association summary (same object as the folder README, without `history`), ordered by
`createdAt` descending.

## 2. Detail

### `GET /api/v1/associations/:id`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Association retrieved successfully",
  "data": {
    "association": {
      "id": "a1...",
      "status": "ACTIVE",
      "driver": {},
      "operator": {},
      "operatorOperational": true,
      "contract": {},
      "consent": {},
      "suspension": {},
      "termination": {},
      "history": []
    }
  }
}
```

`history[]` is newest first. Actions and actors are included; see
[shared-association-lifecycle-and-contracts.md](shared-association-lifecycle-and-contracts.md).

`404 NOT_FOUND` for an unknown id.

## 3. Force-suspend

### `PATCH /api/v1/associations/:id/suspend`

```json
{ "reason": "Compliance check" }
```

`reason` required, 3–1000 characters.

- Only `ACTIVE` -> `SUSPENDED`.
- Sets suspension fields, switches the Driver offline, writes history with `forcedBy: "ADMIN"`, and
  notifies the Driver.
- Terminates the Driver's live Vehicle assignment with that Operator.
- `409 CONFLICT` if the status is not `ACTIVE`.

`200` message: `Association suspended by administrator`.

## 4. Force-terminate

### `PATCH /api/v1/associations/:id/terminate`

```json
{ "reason": "Compliance decision" }
```

`reason` required, 3–1000 characters.

Allowed from `ACTIVE`, `SUSPENDED` and `TERMINATION_REQUESTED`. Result `TERMINATED`; Driver offline;
both Driver and Operator notified; history records `forcedBy: "ADMIN"`. The Driver's live Vehicle
assignment with that Operator is terminated too.

`200` message: `Association terminated by administrator`.

## 5. What Admins cannot do

| Action | Result |
|---|---|
| Confirm an association | No admin route; `/operator/associations/:id/confirm` with an Admin token is `403` |
| Approve an association | No route |
| Reject an invitation | No admin route |
| Update a contract | No admin route |
| List approved Operators | No endpoint |
| View an Operator's address/bank/signature | Not exposed in the KYC queue |

Admin association actions are oversight actions, not a substitute for the Operator's consent flow.
The Operator must still confirm/accept its side.

## 6. Related Operator review

Operators themselves are reviewed as a whole through:

| Method | Path | Use |
|---|---|---|
| GET | `/api/v1/kyc/pending?role=TVDE_OPERATOR` | Queue |
| PATCH | `/api/v1/kyc/:userId/accept-user` | Approve Operator |
| PATCH | `/api/v1/kyc/:userId/reject-user` | Reject Operator |
| PATCH | `/api/v1/kyc/operators/:userId/licence-expiry` | Record IMT expiry |
| GET | `/api/v1/kyc/operators/licence-renewals` | Renewal requests |
| PATCH | `/api/v1/kyc/operators/licence-renewals/:requestId/review` | Approve/reject a renewal |

See
[admin-and-super-admin-reviewing-registrations.md](../02-registration-and-approval/admin-and-super-admin-reviewing-registrations.md#7-reviewing-a-tvde-operator).

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `404` | `NOT_FOUND` | Association id unknown |
| `409` | `ASSOCIATION_INVALID_STATE` | Force-suspend not from ACTIVE; terminate from a closed state |
| `422` | `VALIDATION_ERROR` | Missing/short reason, bad query |
| `403` | `FORBIDDEN` | Non-Admin token |
