# Part 8 — Roles & Permissions

Access is role **and** Operator membership **and** granted permission. A role alone is never
enough.

## 1. Roles

| Role | Relationship to assignments |
|---|---|
| `TVDE_OPERATOR` | Owns the fleet. Implicitly holds every assignment permission. |
| `FLEET_MANAGER` | Acts for one Operator through an `ACTIVE` `OperatorMember`. Holds only granted permissions. |
| `ADMIN` / `SUPER_ADMIN` | Read-only oversight at `/admin/assignments`. No assignment mutations. |
| `DRIVER` | No Part 8 management routes. Assignment state affects ride eligibility. |
| `CUSTOMER` | No access. |

## 2. Fleet Manager requirements

A Fleet Manager gets access only when:

1. the user role is still `FLEET_MANAGER`;
2. the account is not deleted;
3. the `OperatorMember` row is `ACTIVE`;
4. the membership belongs to the target Operator;
5. the required assignment permission is present in `operator_members.permissions`;
6. the Operator is `APPROVED` for every mutation.

The role, membership and permissions are re-read on every request, so an old token cannot retain
access after a change.

## 3. Assignment permissions

| Permission | Allows |
|---|---|
| `ASSIGNMENT_VIEW` | eligible Drivers, eligible Vehicles, list, detail, history |
| `ASSIGNMENT_CREATE` | create |
| `ASSIGNMENT_UPDATE` | change/reassign |
| `ASSIGNMENT_SUSPEND` | suspend |
| `ASSIGNMENT_REACTIVATE` | reactivate |
| `ASSIGNMENT_TERMINATE` | terminate |

The Operator owner implicitly holds all six. An empty permission array means no access.

## 4. Endpoint matrix

| Endpoint | Operator owner | Fleet Manager | Admin |
|---|---|---|---|
| `GET /operator/assignments/eligible-drivers` | ✅ | `ASSIGNMENT_VIEW` | — |
| `GET /operator/assignments/eligible-vehicles` | ✅ | `ASSIGNMENT_VIEW` | — |
| `GET /operator/assignments` | ✅ | `ASSIGNMENT_VIEW` | — |
| `GET /operator/assignments/history` | ✅ | `ASSIGNMENT_VIEW` | — |
| `GET /operator/assignments/:id` | ✅ | `ASSIGNMENT_VIEW` | — |
| `GET /operator/assignments/:id/history` | ✅ | `ASSIGNMENT_VIEW` | — |
| `POST /operator/assignments` | ✅ | `ASSIGNMENT_CREATE` | ❌ |
| `POST /operator/assignments/:id/change` | ✅ | `ASSIGNMENT_UPDATE` | ❌ |
| `PATCH /operator/assignments/:id/suspend` | ✅ | `ASSIGNMENT_SUSPEND` | ❌ |
| `PATCH /operator/assignments/:id/reactivate` | ✅ | `ASSIGNMENT_REACTIVATE` | ❌ |
| `PATCH /operator/assignments/:id/terminate` | ✅ | `ASSIGNMENT_TERMINATE` | ❌ |
| `GET /admin/assignments` | — | — | ✅ |
| `GET /admin/assignments/history` | — | — | ✅ |
| `GET /admin/assignments/:id` | — | — | ✅ |
| `GET /admin/assignments/:id/history` | — | — | ✅ |

## 5. Cross-Operator isolation

- Operator routes never accept an `operatorId` from body or query.
- The Operator is resolved from the owner account or active membership.
- Fetching another Operator’s assignment or Vehicle answers `404`, not `403`, to prevent ID
  probing.
- Admin oversight is global and may filter by `operatorId`.

## 6. Expected authorization failures

| Situation | Response |
|---|---|
| Wrong role | `403 FORBIDDEN` |
| Fleet Manager without an active membership | `403 FORBIDDEN` |
| Fleet Manager missing the required permission | `403 FORBIDDEN` |
| Operator not approved for a mutation | `403 FORBIDDEN` |
| Another Operator’s assignment/Vehicle | `404 NOT_FOUND` |
| Admin calling an Operator mutation route | `403 FORBIDDEN` |
