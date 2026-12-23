# Fleet Manager Panel: RBAC and Associations

For the Fleet Manager frontend. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

A Fleet Manager is not an Operator owner. It acts for an Operator only through an `ACTIVE`
membership and the permissions that owner granted. One person can be a Fleet Manager of **several**
Operators; each membership has its own permissions, and each request is for one Operator
(section 4).

Accounts are created by invitation from the Operator owner: see section 8.

## 1. Sign-in requirements

- Role must be `FLEET_MANAGER`.
- `OperatorMember.status` must be `ACTIVE`.
- The account must be usable (`ACTIVE`).
- Use `POST /api/v1/auth/fleet-manager/login` or `/auth/login` with `X-Auth-Portal: operator`.

Otherwise sign-in is `403`:
`This account is not authorized to sign in to this app.`

An old token cannot keep access after the membership or permissions change: the service re-reads them
on every request.

## 2. What the panel may do

The exact permission is required for each action. The role alone is not enough.

| Action | Endpoint | Permission |
|---|---|---|
| List Drivers | `GET /operator/drivers` | `DRIVER_VIEW` |
| List associations | `GET /operator/associations` | `DRIVER_VIEW` |
| Get association | `GET /operator/associations/:id` | `DRIVER_VIEW` |
| Invite a Driver | `POST /operator/associations` | `DRIVER_INVITE` |
| [Invite a new Driver by email](driver-invitations.md) | `/operator/driver-invitations*` | `DRIVER_INVITE` |
| Update contract | `PATCH /operator/associations/:id/contract` | `DRIVER_INVITE` or `ASSOCIATION_REVIEW` |
| Confirm | `PATCH /operator/associations/:id/confirm` | `ASSOCIATION_REVIEW` |
| Reject/cancel | `PATCH /operator/associations/:id/reject` | `ASSOCIATION_REVIEW` |
| Suspend | `PATCH /operator/associations/:id/suspend` | `ASSOCIATION_SUSPEND` |
| Reinstate | `PATCH /operator/associations/:id/reinstate` | `ASSOCIATION_REINSTATE` |
| Request termination | `PATCH /operator/associations/:id/termination-request` | `ASSOCIATION_TERMINATE` |
| Confirm/decline termination | `PATCH /operator/associations/:id/termination-confirm` / `termination-decline` | `ASSOCIATION_TERMINATION_CONFIRM` |

Vehicle and assignment permissions are separate and are listed in the
[operator licence/Fleet Manager guide](tvde-operator-panel-licence-and-fleet-managers.md#standard-permission-set).

## 3. Owner-only boundaries

| Action | Fleet Manager |
|---|---|
| List members | `403 FORBIDDEN` |
| Change another member's permissions | `403 FORBIDDEN` |
| Invite, suspend, reactivate, deactivate or remove a Fleet Manager | `403` |
| Access another Operator's data | `404 NOT_FOUND` |

Member management is for the owner only (section 8).

## 4. Scoping and `X-Operator-Id`

| The Fleet Manager has | What the client sends |
|---|---|
| One `ACTIVE` membership | Nothing. The Operator is implicit |
| Several `ACTIVE` memberships | `X-Operator-Id: <TvdeOperator id>` on **every** Operator request |

It applies to `/operator/drivers`, `/operator/associations*`, `/operator/vehicles*`,
`/operator/assignments*`, `/operator/driver-eligibility*`, `/operator/driver-invitations*` and
`/fleet-manager/rides*`.

| Status | `code` | Cause |
|---|---|---|
| `400` | `RBAC_OPERATOR_SCOPE_REQUIRED` | Several memberships and no Operator named |
| `400` | `RBAC_OPERATOR_SCOPE_CONFLICT` | The header, query and body name different Operators |
| `403` | `RBAC_MEMBERSHIP_INACTIVE` | No active membership of the named Operator |

The value is only a request: the server re-reads the membership every time. A resource of another
Operator returns `404`, not `403`, to prevent probing. When the user switches Operator, clear cached
lists and permissions.

### Listing your Operators

`GET /api/v1/fleet-manager/memberships`

Requires a `FLEET_MANAGER` Bearer token. It needs **no** `X-Operator-Id`: this is where the id comes
from. Call it after sign-in, and again after `RBAC_MEMBERSHIP_INACTIVE`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Operator memberships retrieved successfully",
  "data": [
    {
      "memberId": "m1...",
      "operatorId": "o9b8...",
      "status": "ACTIVE",
      "permissions": ["DRIVER_VIEW", "VEHICLE_VIEW"],
      "activatedAt": "2026-12-10T09:00:00.000Z",
      "operator": {
        "operatorReference": "TO-6C1A9F3E",
        "tradingName": "Deligo Urban",
        "legalCompanyName": "Deligo Urban Lda",
        "status": "APPROVED"
      }
    }
  ]
}
```

| Field | Use |
|---|---|
| `operatorId` | Send as `X-Operator-Id` |
| `permissions` | Show only the actions allowed **for this Operator** |
| `operator.status` | An Operator that is not `APPROVED` is listed, but actions that need approval return `403 RBAC_OPERATOR_INACTIVE` |
| `operator.tradingName` | Label in the Operator switcher; can be `null` |

Only your own `ACTIVE` memberships are returned, oldest first, without pagination. The list is empty
when none is active. With two or more entries, show an Operator switcher and send the header; with
one, you may omit it.

## 5. Association actions

The payloads and status transitions are the same as the Operator panel:

- [Operator associations and contracts](tvde-operator-panel-associations-and-contracts.md)
- [Shared association lifecycle and contracts](shared-association-lifecycle-and-contracts.md)

For a Fleet Manager, the UI should hide every button whose permission is missing. A request without
the permission returns `403` with a message naming the missing permission.

## 6. Read-only example

A membership with `DRIVER_VIEW` + `VEHICLE_VIEW` can:

- list Drivers, associations and vehicles;
- open details;
- **not** invite, confirm, reject, suspend, reinstate, terminate, create or update a vehicle.

Do not rely on hiding the button alone; the API enforces the permission.

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token expired/revoked; role changed |
| `400` | `RBAC_OPERATOR_SCOPE_REQUIRED`, `RBAC_OPERATOR_SCOPE_CONFLICT` | See section 4 |
| `403` | `FORBIDDEN`, `RBAC_ROLE_FORBIDDEN`, `RBAC_MEMBERSHIP_INACTIVE`, `RBAC_OPERATOR_INACTIVE`, `RBAC_PERMISSION_DENIED` | No active membership, Operator not active, missing permission, owner-only route |
| `404` | `NOT_FOUND` | Resource outside this Operator |
| `409` | `CONFLICT` | Association state does not allow the action |
| `422` | `VALIDATION_ERROR` | Bad body/query |

## 8. Fleet Manager lifecycle

```text
INVITED --accept--> ACTIVE --suspend--> SUSPENDED --reactivate--> ACTIVE
   |                  |                    |
   |                  +----deactivate------+--> DEACTIVATED --reactivate--> ACTIVE
   +--reject--> REMOVED <--remove (from any other state)
```

`REMOVED` is final. `PENDING_VERIFICATION` is reserved and not used.

### Owner (`TVDE_OPERATOR`)

| Request | Body | Notes |
|---|---|---|
| `POST /operator/members/invitations` | `{ "email", "permissions": [] }` | Operator must be `APPROVED`. `201`: `data: { member, emailDelivery }` |
| `POST /operator/members/:memberId/resend-invitation` | none | Only for `INVITED`; issues a new link |
| `GET /operator/members` | none | `data: { members, total }` |
| `PATCH /operator/members/:memberId/permissions` | `{ "permissions": [...] }` | Replaces the list. `data: { member }` |
| `PATCH /operator/members/:memberId/suspend` | `{ "reason" }` (5-500, required) | From `ACTIVE` |
| `PATCH /operator/members/:memberId/reactivate` | none | From `SUSPENDED` or `DEACTIVATED`; Operator must be `APPROVED` |
| `PATCH /operator/members/:memberId/deactivate` | `{ "reason"? }` | From `ACTIVE` or `SUSPENDED` |
| `PATCH /operator/members/:memberId/remove` | `{ "reason"? }` | From any state but `REMOVED` |

`emailDelivery` is `SENT` or `FAILED`; on `FAILED` offer "Resend". A member has `invitationExpired`
for a stale invitation.

| Status | `code` | Cause |
|---|---|---|
| `409` | `INVITATION_ALREADY_PENDING` | An invitation is waiting: resend it |
| `409` | `MEMBER_ALREADY_EXISTS` | Already a member |
| `409` | `MEMBER_INVALID_STATE` | Action not allowed from the current status |
| `409` | `OPERATOR_NOT_APPROVED` | Invite or reactivate before approval |
| `403` | `MEMBER_SUSPENDED_BY_ADMIN` | Only an administrator can lift it |
| `503` | `INVITATION_LINKS_NOT_CONFIGURED` | Server configuration |

### Invited person (not signed in)

The e-mail links to `<INVITATION_BASE_URL>/fleet-manager-invitations/accept?token=...`, valid 7 days.
The panel needs that page.

- `POST /fleet-manager-invitations/accept`
  `{ "token", "password", "firstName"?, "lastName"?, "phone"? }`. `200`:
  `data: { memberId, email, accountCreated }`. Then sign in. A new account needs a strong password;
  an address that is already a Fleet Manager must send **its existing password** to join another
  Operator.
- `POST /fleet-manager-invitations/reject` `{ "token" }`.

| Status | `code` | Cause |
|---|---|---|
| `404` | `INVITATION_NOT_FOUND` | Bad link |
| `409` | `INVITATION_NOT_PENDING` | Already used or withdrawn |
| `410` | `INVITATION_EXPIRED` | Ask for a new one |
| `409` | `INVITATION_EMAIL_IN_USE` | The address belongs to another kind of account |
| `401` | `INVALID_CREDENTIALS` | Wrong password for the existing account |
| `403` | `ACCOUNT_NOT_ELIGIBLE` | Suspended or deactivated account |
| `422` | `VALIDATION_ERROR` | Weak password or bad field |

### Admin

`GET /admin/fleet-managers?status=&operatorId=&page=&limit=` (`admin:fleet-manager:view`),
`PATCH /admin/fleet-managers/:memberId/suspend` `{ "reason" }` (`admin:fleet-manager:suspend`) and
`.../reactivate` `{ "reason"? }` (`admin:fleet-manager:reactivate`).
