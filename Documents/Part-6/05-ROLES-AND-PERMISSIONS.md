# Part 6 — Roles & Permissions

Driver–Operator associations are controlled by role **and** Operator membership **and** granted
permissions. A role alone is never enough.

---

## 1. Roles involved

| Role | Relationship to the module |
|---|---|
| `DRIVER` | Owns their associations. Accepts/rejects invitations, requests associations (when enabled), requests/confirms termination. |
| `TVDE_OPERATOR` | Owns the Operator. Implicitly holds every permission for that Operator and is the only role that can grant permissions. |
| `FLEET_MANAGER` | Acts for one Operator through an `ACTIVE` `OperatorMember` membership. Holds only the permissions granted by the owner. |
| `ADMIN` | Platform oversight: list, inspect, force-suspend and force-terminate. Cannot approve or confirm. |
| `SUPER_ADMIN` | Satisfies every `ADMIN` route. Same association restrictions as `ADMIN`. |
| `CUSTOMER` | No access to this module. |

---

## 2. Fleet Manager membership

A membership links a `FLEET_MANAGER` user to an `Operator`:

| Status | Access |
|---|---|
| `PENDING` | None. Cannot sign in to the operator portal. |
| `ACTIVE` | Access to the Operator's association APIs, limited by `permissions`. |
| `SUSPENDED` | None. Sign-in/refresh is refused. |
| `REMOVED` | None. Kept as history; a new membership can be created later. |

Only one non-`REMOVED` membership per user is allowed.

The signed-in Fleet Manager resolves to **one** Operator automatically. There is no `operatorId`
parameter on operator routes, so cross-Operator access is not expressible from the client. Other
Operators' association IDs answer `404` (not `403`) to avoid ID probing.

---

## 3. Permission list

| Permission | Allows |
|---|---|
| `DRIVER_VIEW` | `GET /operator/drivers`, `GET /operator/associations`, `GET /operator/associations/:id` |
| `DRIVER_INVITE` | `POST /operator/associations`, `PATCH /operator/associations/:id/contract` |
| `ASSOCIATION_REVIEW` | `PATCH /operator/associations/:id/confirm`, `PATCH …/reject`, `PATCH …/contract` |
| `ASSOCIATION_SUSPEND` | `PATCH /operator/associations/:id/suspend` |
| `ASSOCIATION_REINSTATE` | `PATCH /operator/associations/:id/reinstate` |
| `ASSOCIATION_TERMINATE` | `PATCH /operator/associations/:id/termination-request` |
| `ASSOCIATION_TERMINATION_CONFIRM` | `PATCH …/termination-confirm`, `PATCH …/termination-decline` |

The Operator owner (`TVDE_OPERATOR`) implicitly has all seven. Admins do not use these permissions;
they have separate admin routes.

An empty `permissions` array is the safe default: the Fleet Manager can do nothing. The column is
backed by a non-null array default (`{}`), so a membership can never hold `NULL` permissions.

---

## 4. Endpoint access matrix

| Endpoint | Driver | Operator owner | Fleet Manager | Admin |
|---|---|---|---|---|
| `GET /drivers/me/available-operators` | ✅ | — | — | — |
| `GET /drivers/me/associations` | ✅ own | — | — | — |
| `GET /drivers/me/associations/:id` | ✅ own | — | — | — |
| `POST /drivers/me/associations` | ✅ flag | — | — | — |
| `PATCH /drivers/me/associations/:id/accept` | ✅ own | — | — | — |
| `PATCH /drivers/me/associations/:id/reject` | ✅ own | — | — | — |
| Driver termination request/confirm/decline | ✅ own | — | — | — |
| `GET /operator/drivers` | — | ✅ | `DRIVER_VIEW` | — |
| `GET /operator/associations` | — | ✅ | `DRIVER_VIEW` | — |
| `GET /operator/associations/:id` | — | ✅ | `DRIVER_VIEW` | — |
| `POST /operator/associations` | — | ✅ | `DRIVER_INVITE` | — |
| `PATCH …/contract` | — | ✅ | `DRIVER_INVITE` or `ASSOCIATION_REVIEW` | — |
| `PATCH …/confirm` | — | ✅ | `ASSOCIATION_REVIEW` | — |
| `PATCH …/reject` | — | ✅ | `ASSOCIATION_REVIEW` | — |
| `PATCH …/suspend` | — | ✅ | `ASSOCIATION_SUSPEND` | — |
| `PATCH …/reinstate` | — | ✅ | `ASSOCIATION_REINSTATE` | — |
| `PATCH …/termination-request` | — | ✅ | `ASSOCIATION_TERMINATE` | — |
| `PATCH …/termination-confirm` | — | ✅ | `ASSOCIATION_TERMINATION_CONFIRM` | — |
| `PATCH …/termination-decline` | — | ✅ | `ASSOCIATION_TERMINATION_CONFIRM` | — |
| `GET /operator/members` | — | ✅ | ❌ | — |
| `PATCH /operator/members/:id/permissions` | — | ✅ | ❌ | — |
| `GET /associations` | — | — | — | ✅ |
| `GET /associations/:id` | — | — | — | ✅ |
| `PATCH /associations/:id/suspend` | — | — | — | ✅ |
| `PATCH /associations/:id/terminate` | — | — | — | ✅ |

---

## 5. Owner-only permission management

Only `TVDE_OPERATOR` can call:

- `GET /operator/members`
- `PATCH /operator/members/:memberId/permissions`

Payload replaces the permission set:

```json
{ "permissions": ["DRIVER_VIEW", "DRIVER_INVITE", "ASSOCIATION_REVIEW"] }
```

Rules:

- Duplicate permissions are rejected by validation.
- Unknown permissions are rejected.
- The member must belong to the caller's Operator (otherwise `404`).
- `REMOVED` members cannot receive permissions (`400`).
- A Fleet Manager calling these routes gets `403` even with all association permissions.

The development seed creates `fleet.manager@deligo.test` with all seven permissions so every flow
can be tried locally. In production, grant only what is needed.

---

## 6. Explicit consent

| Action | Who | What is recorded |
|---|---|---|
| Invitation sent | Operator/FM | `requestedById`, history `INVITED`, `NOTIFICATION_SENT` |
| Driver accepts | Driver | `driverConsentAt`, history `ACCEPTED` |
| Operator confirms | Operator/FM | `operatorApprovedAt`, `operatorApprovedById`, history `CONFIRMED` / `OPERATOR_APPROVED` |
| Activation | — | `activatedAt`; requires both consent timestamps |
| Suspension | Operator/FM/Admin | `suspendedAt/By`, reason, history `SUSPENDED` |
| Termination | Either party | request reason/party, confirmation actor, history |
| Contract change | Operator/FM | `contractVersion`, history `CONTRACT_UPDATED`, consent reset |

A Fleet Manager acting on the Operator's behalf is recorded as the actor (`actorId` / `actorRole`)
in history; the Operator owner still receives key notifications.

---

## 7. Cross-Operator isolation

- Fleet Manager and Operator routes never accept an `operatorId` from the body/query for
  association actions. The Operator is resolved from the membership/ownership.
- Requesting another Operator's association ID returns `404`.
- Inviting a Driver who already has a live association returns `409 ASSOCIATION_DUPLICATE`.
- An unapproved or licence-expired Operator cannot invite or activate (`409 OPERATOR_NOT_ELIGIBLE`
  / `OPERATOR_LICENCE_EXPIRED`).
