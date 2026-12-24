# TVDE Operator Panel: IMT Licence and Fleet Managers

For the Operator panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. IMT licence renewal

An approved Operator **requests** new licence dates; an Admin decides. Nothing changes until the
Admin approves: eligibility and dispatch keep using the dates already on the Operator.

```text
Operator: PATCH /operator/licence                         -> 202, request is PENDING
Admin:    PATCH /kyc/operators/licence-renewals/:id/review -> APPROVED or REJECTED
```

### `PATCH /api/v1/operator/licence`

Requires a `TVDE_OPERATOR` token. The Operator must be `APPROVED`; any other status is
`403 FORBIDDEN`.

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z",
  "documentKey": "operator-documents/<operatorId>/IMT_LICENCE_CERTIFICATE/<uuid>.pdf"
}
```

| Field | Rule |
|---|---|
| `licenceExpiresAt` | Required; future; after `licenceIssuedAt` |
| `licenceIssuedAt` | Optional; omitted keeps the stored value; cannot be in the future |
| `documentKey` | Optional evidence for the Admin; `storageKey` from `POST /api/v1/operator/documents/uploads` with `documentType=IMT_LICENCE_CERTIFICATE` ([upload](tvde-operator-panel-profile-and-company-documents.md#5-company-documents)). `documentUrl` is `422` |

Requires an existing `imtLicenceNumber`; otherwise `400 BAD_REQUEST`.

`202` returns the **request**, not the Operator row:

```json
{
  "success": true,
  "statusCode": 202,
  "message": "IMT licence renewal submitted for Admin review",
  "data": {
    "id": "r1...",
    "tvdeOperatorId": "o9b8...",
    "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
    "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
    "documentUrl": "operator-documents/o9b8.../IMT_LICENCE_CERTIFICATE/6f1c....pdf",
    "status": "PENDING",
    "submittedById": "u4...",
    "submittedAt": "2026-12-10T10:00:00.000Z",
    "reviewedById": null,
    "reviewedAt": null,
    "rejectionReason": null,
    "createdAt": "2026-12-10T10:00:00.000Z",
    "updatedAt": "2026-12-10T10:00:00.000Z"
  }
}
```

The response field `documentUrl` holds the private storage key, not a link.

### Following the request

`GET /api/v1/operator/onboarding/status` returns the newest request as `data.licenceRenewal`
(`null` if there is none):

```json
{
  "id": "r1...",
  "status": "REJECTED",
  "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
  "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
  "submittedAt": "2026-12-10T10:00:00.000Z",
  "reviewedAt": "2026-12-11T09:00:00.000Z",
  "rejectionReason": "The certificate does not show the new expiry date"
}
```

| `status` | Meaning | UI |
|---|---|---|
| `PENDING` | Waiting for an Admin | Show "under review"; keep showing the current expiry |
| `APPROVED` | New dates are on the Operator | Show the new expiry |
| `REJECTED` | Refused | Show `rejectionReason`; allow a new request |
| `SUPERSEDED` | Replaced by a newer request, or by an Admin entering the dates directly | Nothing to do |

Only one request can be `PENDING`; a new one supersedes it. The Operator is notified of the decision.

An expired licence blocks dispatch for every Driver associated with the Operator, even when the
association is `ACTIVE`. A missing expiry also blocks new association activation. A pending request
does not lift either block, so ask Operators to renew well before the expiry date.

## 2. Fleet Managers: invite and manage

Owner only. The Operator must be `APPROVED` to invite or reactivate.

| Action | API |
|---|---|
| Invite (the person creates their account from the e-mail link) | `POST /operator/members/invitations` `{ "email", "permissions": [] }` |
| Send the invitation again | `POST /operator/members/:memberId/resend-invitation` |
| Suspend | `PATCH /operator/members/:memberId/suspend` `{ "reason" }` |
| Reactivate | `PATCH /operator/members/:memberId/reactivate` |
| Deactivate / remove | `PATCH /operator/members/:memberId/deactivate` / `remove` `{ "reason"? }` |
| List existing members | `GET /operator/members` |
| Replace a member's permissions | `PATCH /operator/members/:memberId/permissions` |

An empty permission list is valid and means the member can do nothing yet. States, response bodies,
errors and the accept page are in the
[Fleet Manager guide](fleet-manager-panel-rbac-and-associations.md#8-fleet-manager-lifecycle).

An accepted Fleet Manager signs in with `POST /api/v1/auth/fleet-manager/login` (or the shared
`/auth/login` with `X-Auth-Portal: operator`) and must have an `ACTIVE` membership.

## 3. List members

### `GET /api/v1/operator/members`

Operator owner only (`TVDE_OPERATOR`). A Fleet Manager gets `403 FORBIDDEN`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fleet Manager memberships retrieved successfully",
  "data": {
    "members": [
      {
        "id": "m1...",
        "status": "ACTIVE",
        "permissions": [
          "DRIVER_VIEW",
          "DRIVER_INVITE",
          "ASSOCIATION_REVIEW"
        ],
        "invitedAt": "2026-12-01T09:00:00.000Z",
        "activatedAt": "2026-12-01T09:05:00.000Z",
        "suspendedAt": null,
        "suspensionReason": null,
        "removedAt": null,
        "removalReason": null,
        "user": {
          "id": "u7...",
          "firstName": "Rui",
          "lastName": "Costa",
          "email": "rui@example.com",
          "phone": null,
          "role": "FLEET_MANAGER",
          "status": "ACTIVE"
        }
      }
    ],
    "total": 1
  }
}
```

Member statuses: `PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED`. Historical `REMOVED` rows are returned.
There is no pagination or `meta` on this endpoint.

## 4. Replace permissions

### `PATCH /api/v1/operator/members/:memberId/permissions`

Operator owner only.

```json
{
  "permissions": [
    "DRIVER_VIEW",
    "DRIVER_INVITE",
    "ASSOCIATION_REVIEW",
    "VEHICLE_VIEW"
  ]
}
```

The array **replaces** the current set. It cannot contain duplicates. It has at most 22 entries.
Each change is recorded in the server's Operator audit log.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fleet Manager permissions updated successfully",
  "data": {
    "member": {
      "id": "m1...",
      "status": "ACTIVE",
      "permissions": [
        "DRIVER_VIEW",
        "DRIVER_INVITE",
        "ASSOCIATION_REVIEW",
        "VEHICLE_VIEW"
      ],
      "user": {
        "id": "u7...",
        "firstName": "Rui",
        "lastName": "Costa",
        "email": "rui@example.com",
        "phone": null,
        "role": "FLEET_MANAGER",
        "status": "ACTIVE"
      }
    }
  }
}
```

- `404 NOT_FOUND` if the member is not under this Operator.
- `400 BAD_REQUEST` if the member is `REMOVED`.
- `422 VALIDATION_ERROR` for duplicates, too many entries or an unknown permission.

### Standard permission set

| Permission | Allows |
|---|---|
| `DRIVER_VIEW` | List Drivers, associations, eligibility |
| `DRIVER_INVITE` | Create association invitations and update contracts |
| `ASSOCIATION_REVIEW` | Confirm/reject pending associations and update contracts |
| `ASSOCIATION_SUSPEND` | Suspend an active association |
| `ASSOCIATION_REINSTATE` | Reinstate a suspended association |
| `ASSOCIATION_TERMINATE` | Request termination |
| `ASSOCIATION_TERMINATION_CONFIRM` | Confirm/decline a termination request |
| `ASSOCIATION_MANAGE` | Accepted and stored; no route checks it yet |
| `CONTRACT_UPLOAD` | Accepted and stored; no route checks it yet |
| `CONTRACT_ACCEPT` | Accepted and stored; no route checks it yet |
| `VEHICLE_VIEW` | List/read vehicles |
| `VEHICLE_CREATE` | Create a vehicle |
| `VEHICLE_UPDATE` | Update vehicle details/photos/submit |
| `VEHICLE_DOCUMENT_MANAGE` | Add/replace vehicle documents |
| `VEHICLE_SUSPEND` | Suspend a vehicle |
| `VEHICLE_DEACTIVATE` | Deactivate a vehicle |
| `ASSIGNMENT_VIEW` | List assignments/candidates/history |
| `ASSIGNMENT_CREATE` | Create an assignment |
| `ASSIGNMENT_UPDATE` | Change/reassign an assignment |
| `ASSIGNMENT_SUSPEND` | Suspend an assignment |
| `ASSIGNMENT_REACTIVATE` | Reactivate an assignment |
| `ASSIGNMENT_TERMINATE` | Terminate an assignment |
| `EARNING_VIEW` | Read the earnings of the Operator's Drivers |
| `PAYOUT_VIEW` | Read the payouts of the Operator's Drivers |
| `PAYOUT_REVIEW` | Review a payout, when Operator review is enabled |
| `OPERATOR_FINANCE_VIEW` | Read the Operator's revenue, balances and reports |
| `OPERATOR_SETTLEMENT_VIEW` | Read the Operator's settlements |

## 5. Permission boundaries

| Actor | Can manage members? | Access basis |
|---|---|---|
| `TVDE_OPERATOR` owner | Yes | Implicitly has every permission |
| `FLEET_MANAGER` | No | Only an `ACTIVE` membership with granted permissions |
| `ADMIN` | No | Admin association routes only; cannot confirm on the Operator's behalf |

An old token cannot keep access after a role change, membership removal or permission change: the
service re-reads the membership and permissions on every request.

## 6. Fleet Manager login

`POST /api/v1/auth/fleet-manager/login`

```json
{
  "email": "fleet.manager@deligo.test",
  "password": "Fleet@123",
  "rememberMe": true
}
```

The account must have an `ACTIVE` membership. A `PENDING`, `SUSPENDED` or `REMOVED` membership gets
`403 FORBIDDEN` at sign-in.

## 7. Errors

| Status | `code` / message | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` | No licence number; bad licence ordering; removed member |
| `403` | `FORBIDDEN` | Not owner; member not active; Fleet Manager calling owner route; licence renewal by an Operator that is not `APPROVED` |
| `404` | `NOT_FOUND` | Operator/member not found |
| `422` | `VALIDATION_ERROR` | Bad dates, duplicate permissions, unknown permission |
