# Part 3 — Fleet Manager Management Workflow

> Derived from `src/modules/operator/operator.access.ts`, `src/modules/association/association.access.ts`
> (members + permissions), `src/modules/{vehicle,assignment,eligibility}/*.access.ts`,
> `src/middlewares/operator.ts`, and `prisma/schema/manager.prisma`.

## Purpose & Scope

Fleet Managers act on behalf of a single TVDE Operator within explicitly granted permissions. Every
module that a Fleet Manager can touch (associations, vehicles, assignments, eligibility) re-checks
two things: an **active membership** with the Operator, and the **granted permission** for the action.

## Actors & Roles

| Actor | Role |
|---|---|
| `TVDE_OPERATOR` (owner) | Lists members, grants/revokes per-member permissions. |
| `FLEET_MANAGER` | Acts within their Operator and permission set. |

## Preconditions

- A `FleetManagerPermission`-bearing `OperatorMember` row links the Fleet Manager's user to an
  Operator (`status: ACTIVE`). Memberships are provisioned by the operator (seed/dev) and managed via
  `GET /operator/members` and `PATCH /operator/members/:memberId/permissions`.

## Permission Model

`FleetManagerPermission` covers per-module grants: `DRIVER_VIEW`, `DRIVER_INVITE`,
`ASSOCIATION_REVIEW`, `ASSOCIATION_SUSPEND`, `ASSOCIATION_REINSTATE`, `ASSOCIATION_TERMINATE`,
`ASSOCIATION_TERMINATION_CONFIRM`, `ASSOCIATION_MANAGE`, `CONTRACT_UPLOAD`, `CONTRACT_ACCEPT`,
`VEHICLE_VIEW`, `VEHICLE_CREATE`, `VEHICLE_UPDATE`, `VEHICLE_DOCUMENT_MANAGE`, `VEHICLE_SUSPEND`,
`VEHICLE_DEACTIVATE`, `ASSIGNMENT_VIEW`, `ASSIGNMENT_CREATE`, `ASSIGNMENT_UPDATE`,
`ASSIGNMENT_SUSPEND`, `ASSIGNMENT_REACTIVATE`, `ASSIGNMENT_TERMINATE`, `EARNING_VIEW`,
`PAYOUT_VIEW` and `PAYOUT_REVIEW`. The Operator's owner implicitly has all of them (`ALL` in
`association.access.ts`, which is not a value that can be granted).

## Step-by-Step Flow

```
Owner lists members          GET  /operator/members
Owner sets permissions       PATCH /operator/members/:memberId/permissions

Fleet Manager acts:
  resolve operator context   OperatorAccess/AssociationAccess/VehicleAccess/AssignmentAccess
       └ active OperatorMember (status ACTIVE) → operatorId
       └ requirePermission(ctx, '<ACTION>')     → 403 if not granted
  proceed with the scoped action (association / vehicle / assignment / eligibility read)
```

## State Transitions

`OperatorMember.status`: `ACTIVE` (the only state honored at runtime) vs historical `suspended` /
`removed`. A member with a non-`ACTIVE` membership is treated as having no operator scope.

## Side Effects / Hooks / Redis & Audit

- Fleet-Manager actions reuse the same service paths as the Operator, so the same eligibility hooks
  and audit history are produced (`ASSOCIATION_CHANGE`, `VEHICLE_CHANGE`, `ASSIGNMENT_CHANGE`, etc.).
- The actor's **role snapshot** is recorded in history rows, so a later role change does not rewrite
  the audit trail.

## Failure & Edge-Case Handling

- A Fleet Manager with no active membership, or without the required permission, receives `403`.
- `requireActiveFleetMember` verifies the membership is `ACTIVE`; the auth middleware already
  guarantees the account is not deleted/blocked.
- Operator-owner routes (`GET /operator/members`, `PATCH .../permissions`) are restricted to
  `TVDE_OPERATOR` only — a Fleet Manager cannot manage other members.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET | `/api/v1/operator/members` | TVDE_OPERATOR |
| PATCH | `/api/v1/operator/members/:memberId/permissions` | TVDE_OPERATOR |
| (module routes) | `/operator/associations`, `/operator/vehicles`, `/operator/assignments`, `/operator/driver-eligibility` | TVDE_OPERATOR, FLEET_MANAGER (permission-checked) |
