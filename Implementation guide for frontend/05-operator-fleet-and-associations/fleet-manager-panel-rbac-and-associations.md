# Fleet Manager Panel: RBAC and Associations

For the Fleet Manager frontend. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

A Fleet Manager is not an Operator owner. It acts for one Operator only through an `ACTIVE`
membership and the permissions the owner granted.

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
| Create a Fleet Manager | No API |
| Remove a Fleet Manager | No API |
| Access another Operator's data | `404 NOT_FOUND` |

The owner is the only one who can call `GET /operator/members` and
`PATCH /operator/members/:memberId/permissions`.

## 4. Scoping

Every Operator route resolves the Operator from the authenticated owner/membership. The client never
sends `operatorId` on these routes.

- A Fleet Manager sees only its Operator's Drivers, associations and vehicles.
- Another Operator's id returns `404`, not `403`, to prevent probing.
- The Fleet Manager does not need to select an Operator in the UI; it is implicit.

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
| `403` | `FORBIDDEN` | No active membership, missing permission, owner-only route |
| `404` | `NOT_FOUND` | Resource outside this Operator |
| `409` | `CONFLICT` | Association state does not allow the action |
| `422` | `VALIDATION_ERROR` | Bad body/query |
