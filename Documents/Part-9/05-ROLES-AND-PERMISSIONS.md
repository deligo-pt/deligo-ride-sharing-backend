# Part 9 — Roles & Permissions

Access is role **and**, for Operator routes, membership and `DRIVER_VIEW`. A role alone is never
enough.

## 1. Roles

| Role | Relationship to eligibility management |
|---|---|
| `ADMIN` / `SUPER_ADMIN` | Global read and management; the only role that can create/revoke overrides. |
| `TVDE_OPERATOR` | Reads and rechecks Drivers in its own fleet. Implicitly holds every permission. |
| `FLEET_MANAGER` | Same read/recheck access, only with an `ACTIVE` membership and `DRIVER_VIEW`. |
| `DRIVER` | Reads only their own eligibility and history. |
| `CUSTOMER` | No access. |

## 2. Fleet Manager requirements

1. role is still `FLEET_MANAGER`;
2. account is not deleted;
3. `OperatorMember.status = ACTIVE`;
4. membership belongs to the target Operator;
5. `DRIVER_VIEW` is present in `operator_members.permissions`.

The role, membership and permission are re-read on every request. An old token cannot keep access
after a change.

## 3. Endpoint matrix

| Endpoint | Operator owner | Fleet Manager | Admin |
|---|---|---|---|
| `GET /admin/driver-eligibility` | — | — | ✅ |
| `GET /admin/driver-eligibility/:id` | — | — | ✅ |
| `GET /admin/driver-eligibility/:id/history` | — | — | ✅ |
| `GET /admin/driver-eligibility/:id/audit` | — | — | ✅ |
| `POST /admin/driver-eligibility/:id/recheck` | — | — | ✅ |
| `POST /admin/driver-eligibility/:id/overrides` | — | — | ✅ |
| `PATCH /admin/driver-eligibility/:id/overrides/:overrideId/revoke` | — | — | ✅ |
| `GET /operator/driver-eligibility` | ✅ | `DRIVER_VIEW` | — |
| `GET /operator/driver-eligibility/:id` | ✅ | `DRIVER_VIEW` | — |
| `GET /operator/driver-eligibility/:id/history` | ✅ | `DRIVER_VIEW` | — |
| `GET /operator/driver-eligibility/:id/audit` | ✅ | `DRIVER_VIEW` | — |
| `POST /operator/driver-eligibility/:id/recheck` | ✅ | `DRIVER_VIEW` | — |
| `GET /drivers/me/eligibility` | — | — | — (Driver only) |
| `GET /drivers/me/eligibility/history` | — | — | — (Driver only) |

## 4. Operator scope

- The Operator is resolved from the owner account or an active membership.
- Operator routes never accept `operatorId` from the body or query.
- A Driver is visible only while the association is `ACTIVE`, `SUSPENDED` or
  `TERMINATION_REQUESTED`.
- Another Operator’s Driver answers `404`, not `403`, to prevent ID probing.
- Admin oversight is global and may filter by `operatorId`.

## 5. Override control

Manual overrides are a compliance control. They are **Admin-only**:

- Operators can read the verdict and request a recheck;
- Operators cannot block a Driver outside the existing KYC/user-suspension workflow;
- Operators cannot grant an exemption.

This keeps the party that benefits from a Driver’s availability from exempting its own compliance
gaps.

## 6. Expected authorization failures

| Situation | Response |
|---|---|
| Wrong role | `403 FORBIDDEN` |
| Fleet Manager without an active membership | `403 FORBIDDEN` |
| Fleet Manager without `DRIVER_VIEW` | `403 FORBIDDEN` |
| Operator calling an Admin override route | `403 FORBIDDEN` |
| Another Operator’s Driver | `404 NOT_FOUND` |
| Customer calling a Part 9 route | `403 FORBIDDEN` |
