# Fleet Management — Driver–Operator Associations

## Navigation

- Module Purpose
- Current Status of the API
- Panels That Use This Module
- Data Model
- Membership and Sign-in
- Permission Boundaries
- APIs
- Association Workflow Summary
- Eligibility and Operational Validity
- Known Limitations
- Related Modules

Related Documentation: Driver and KYC, Vehicle Management, Operator Onboarding, Authentication and Roles, Common Workflows, the full Part 6 package in [`Documents/Part-6`](../../Documents/Part-6/README.md) and the Part 7 package in [`Documents/Part-7`](../../Documents/Part-7/README.md).

## Module Purpose

Fleet Management is where an approved TVDE Operator organises its people: Fleet Managers who work
for the Operator, Drivers associated with the Operator, and the vehicles assigned to those Drivers.

Part 6 adds the missing **Driver–Operator association** API. A Driver must have a live association
with an approved, licensed Operator before dispatch eligibility can pass.

## Current Status of the API

| Capability | Status |
|---|---|
| Fleet Manager sign-in, refresh, logout, sessions, password recovery | Available |
| Shared APIs (profile, notifications, support, uploads) | Available |
| Invite/create a Fleet Manager account or membership | **Not available.** Memberships still require a database/migration step. |
| Suspend/remove a Fleet Manager membership | **Not available.** |
| Grant/revoke Fleet Manager association permissions | **Available** (owner-only `PATCH /operator/members/:id/permissions`) |
| Invite a Driver / manage the association lifecycle | **Available** (Part 6) |
| Driver-initiated association request | **Available behind `ALLOW_DRIVER_INITIATED_ASSOCIATION`** (off by default) |
| List an Operator's Drivers | **Available** (`GET /operator/drivers`, permission-gated) |
| List an Operator's associations | **Available** (`GET /operator/associations`) |
| List an Operator's vehicles | **Available** (`GET /operator/vehicles`, Part 7) |
| Manage Operator vehicles | **Available** with `VEHICLE_*` permissions (Part 7) |
| Assign/unassign a vehicle to a Driver | Still not available as a separate action. |
| Operator-scoped rides, finance or analytics | Not available |

Full request/response reference: [`Documents/Part-6/03-API-ENDPOINTS.md`](../../Documents/Part-6/03-API-ENDPOINTS.md).
Workflows: [`Documents/Part-6/04-WORKFLOWS.md`](../../Documents/Part-6/04-WORKFLOWS.md).

## Panels That Use This Module

| Panel | What it can do today |
|---|---|
| TVDE Operator Panel | Invite Drivers, review/confirm/reject, suspend/reinstate, request/confirm termination, manage Fleet Manager permissions, renew the IMT licence. |
| Fleet Manager Panel | The same association actions, limited to the permissions the Operator granted, only for its own Operator. |
| Driver Panel | See invitations, accept/reject, request termination, confirm/decline an Operator termination request. |
| Admin Panel | List/inspect any association and force-suspend or force-terminate. Admins **cannot** approve or confirm. |

## Data Model

| Record | Statuses | Meaning |
|---|---|---|
| Operator member | `PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED` | Links a Fleet Manager to an Operator. Only `ACTIVE` gives access; `permissions` is the granted action list. |
| Driver–Operator association | `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`, `ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`, `REJECTED`, `TERMINATED` (+ legacy `PENDING`) | Contractual relationship between one Driver and one Operator. One live association per Driver. |
| Driver–vehicle assignment | `PENDING`, `ACTIVE`, `TERMINATED` | Separate from the association. One active vehicle per Driver and per vehicle. |
| Association history | — | Append-only audit of every action, actor, status change and reason. |

The full schema is in [`Documents/Part-6/01-DATABASE-SCHEMA.md`](../../Documents/Part-6/01-DATABASE-SCHEMA.md).

## Membership and Sign-in

- A Fleet Manager signs in with `X-Auth-Portal: operator` (same portal as the Operator) or the
  legacy `/auth/fleet-manager/login`. The refresh cookie is `rt_operator`.
- Sign-in/refresh requires an `ACTIVE` membership under an Operator.
- The membership is checked at sign-in and refresh; an access token already issued stays valid
  until it expires unless sessions are revoked.
- The local seed creates `fleet.manager@deligo.test` with an `ACTIVE` membership of the approved
  dev Operator and all association permissions.

## Permission Boundaries

| Request | Result for a Fleet Manager |
|---|---|
| Operator onboarding routes | `403`. Onboarding is for the `TVDE_OPERATOR` owner. |
| `GET /operator/drivers`, `GET /operator/associations` | Allowed with `DRIVER_VIEW`. |
| Invite Driver, update contract | `DRIVER_INVITE` (contract also accepts `ASSOCIATION_REVIEW`). |
| Confirm/reject | `ASSOCIATION_REVIEW`. |
| Suspend/reinstate | `ASSOCIATION_SUSPEND` / `ASSOCIATION_REINSTATE`. |
| Termination request / confirm | `ASSOCIATION_TERMINATE` / `ASSOCIATION_TERMINATION_CONFIRM`. |
| Member list or permission changes | `403`; owner only. |
| Admin APIs | `403`. |

All Operator routes are scoped to the actor's Operator. Another Operator's association id answers
`404`.

## APIs

### Driver

| Method | Endpoint |
|---|---|
| GET | `/api/v1/drivers/me/available-operators` |
| GET | `/api/v1/drivers/me/associations` |
| GET | `/api/v1/drivers/me/associations/:id` |
| POST | `/api/v1/drivers/me/associations` (feature flag) |
| PATCH | `/api/v1/drivers/me/associations/:id/accept` |
| PATCH | `/api/v1/drivers/me/associations/:id/reject` |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-request` |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-confirm` |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-decline` |

### Operator / Fleet Manager

| Method | Endpoint |
|---|---|
| GET | `/api/v1/operator/drivers` |
| GET | `/api/v1/operator/associations` |
| GET | `/api/v1/operator/associations/:id` |
| POST | `/api/v1/operator/associations` |
| PATCH | `/api/v1/operator/associations/:id/contract` |
| PATCH | `/api/v1/operator/associations/:id/confirm` |
| PATCH | `/api/v1/operator/associations/:id/reject` |
| PATCH | `/api/v1/operator/associations/:id/suspend` |
| PATCH | `/api/v1/operator/associations/:id/reinstate` |
| PATCH | `/api/v1/operator/associations/:id/termination-request` |
| PATCH | `/api/v1/operator/associations/:id/termination-confirm` |
| PATCH | `/api/v1/operator/associations/:id/termination-decline` |
| GET | `/api/v1/operator/members` (owner only) |
| PATCH | `/api/v1/operator/members/:memberId/permissions` (owner only) |

### Admin

| Method | Endpoint |
|---|---|
| GET | `/api/v1/associations` |
| GET | `/api/v1/associations/:id` |
| PATCH | `/api/v1/associations/:id/suspend` |
| PATCH | `/api/v1/associations/:id/terminate` |

## Association Workflow Summary

```text
Operator/FM invite
      INVITED -> PENDING_ACCEPTANCE
                     | Driver accepts (consent)
                     v
                PENDING_REVIEW
                     | Operator confirms
                     v
                  ACTIVE
                 /      \
          suspend        termination request
             v                    v
         SUSPENDED        TERMINATION_REQUESTED
             |                    |
       reinstate          counterparty confirms
             v                    v
          ACTIVE             TERMINATED
```

Driver-initiated (flag on): `PENDING_REVIEW` → Operator approves → `PENDING_ACCEPTANCE` → Driver
accepts → `ACTIVE`.

- The Driver must explicitly consent before activation.
- A signed contract (type, reference, start date, document, `SIGNED`) is required before activation
  when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true` (default).
- Changing the contract after consent resets consent and asks the Driver to accept again.
- Termination does not delete the Driver account/profile, the association history or the vehicle
  assignment.
- Full details and edge cases: [`Documents/Part-6/04-WORKFLOWS.md`](../../Documents/Part-6/04-WORKFLOWS.md),
  [`05-ROLES-AND-PERMISSIONS.md`](../../Documents/Part-6/05-ROLES-AND-PERMISSIONS.md),
  [`06-ERRORS.md`](../../Documents/Part-6/06-ERRORS.md).

## Eligibility and Operational Validity

A live association (`ACTIVE`, or `TERMINATION_REQUESTED` while pending) is necessary but not
sufficient: KYC, documents, vehicle approval, vehicle documents and the assignment must also pass.

- `SUSPENDED` → `OPERATOR_ASSOCIATION_SUSPENDED`
- Open invitation/request → `OPERATOR_ASSOCIATION_PENDING`
- Closed latest → `OPERATOR_ASSOCIATION_REJECTED` / `OPERATOR_ASSOCIATION_TERMINATED`
- No record → `OPERATOR_ASSOCIATION_MISSING`
- `TERMINATION_REQUESTED` stays eligible and appears in `warnings`.

`operatorOperational` in association responses is `false` when the Operator is not approved, has no
IMT licence number, or its licence is expired/missing. The stored association status is not changed
automatically; dispatch eligibility blocks with `OPERATOR_SUSPENDED`, `OPERATOR_NOT_APPROVED`,
`OPERATOR_LICENCE_MISSING`, `OPERATOR_LICENCE_EXPIRED` or `OPERATOR_LICENCE_EXPIRY_MISSING`.

## Known Limitations

- No API creates/suspends/removes Fleet Manager **memberships**; only permissions can be managed.
- No multiple simultaneous live associations (one per Driver, enforced by the database).
- Driver-initiated requests are disabled by default.
- No Operator-scoped vehicle assignment action. Vehicle CRUD/document management is available in Part 7.
- Operator suspension/licence expiry is enforced at runtime; associations are not mass-updated.

## Related Modules

- Operator Onboarding: licence dates and approval.
- Driver and KYC: eligibility and documents.
- Vehicle Management: Operator/Fleet Manager vehicle lifecycle and the Driver's read-only vehicle.
- Authentication and Roles: portal, membership and sessions.
