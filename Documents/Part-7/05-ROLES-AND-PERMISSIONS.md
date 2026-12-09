# Part 7 — Roles and Permissions

**Status:** Phase 3 (CRUD, document verification, approval, suspension and deactivation delivered)

Vehicle access is controlled by role **and** Operator ownership/membership **and** granted
permissions. A role alone is never enough.

---

## 1. Roles

| Role | Relationship to vehicles |
|---|---|
| `TVDE_OPERATOR` | Owns the Operator. Implicitly holds every vehicle permission for that Operator. |
| `FLEET_MANAGER` | Acts for one Operator through an `ACTIVE` membership. Holds only the permissions granted by the owner. |
| `ADMIN` | Platform review: global list/detail and vehicle approval/rejection. |
| `SUPER_ADMIN` | Same as `ADMIN`; satisfies every `ADMIN` route. |
| `DRIVER` | Read-only `GET /vehicles/me`; cannot create, edit or approve a vehicle. |
| `CUSTOMER` | No access. |

The Operator must be `APPROVED`. An Operator in `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `REJECTED`,
`SUSPENDED` or `DEACTIVATED` cannot use vehicle management.

---

## 2. Fleet Manager membership

A `FLEET_MANAGER` gets access only when:

1. The user still has role `FLEET_MANAGER` in the database.
2. The user account is not deleted.
3. The `OperatorMember` row is `ACTIVE`.
4. The Operator is `APPROVED`.
5. The required permission is present in `operator_members.permissions`.

A PENDING, SUSPENDED or REMOVED membership gives no access. Role and membership are re-checked on
every request, so a stale token cannot preserve access.

---

## 3. Vehicle permissions

| Permission | Allows |
|---|---|
| `VEHICLE_VIEW` | `GET /operator/vehicles`, `GET /operator/vehicles/:id`, document/history reads |
| `VEHICLE_CREATE` | `POST /operator/vehicles` |
| `VEHICLE_UPDATE` | `PATCH /operator/vehicles/:id`, submit/resubmit, vehicle photos |
| `VEHICLE_DOCUMENT_MANAGE` | Add or replace vehicle document versions |
| `VEHICLE_SUSPEND` | Suspend an approved vehicle |
| `VEHICLE_DEACTIVATE` | Deactivate a vehicle |

The Operator owner implicitly holds all six. Admin actions do not use Fleet Manager permissions.

---

## 4. Current endpoint access matrix

| Endpoint | Driver | Operator owner | Fleet Manager | Admin |
|---|---|---|---|---|
| `GET /vehicles/me` | ✅ own | — | — | — |
| `GET /operator/vehicles` | — | ✅ | `VEHICLE_VIEW` | — |
| `POST /operator/vehicles` | — | ✅ | `VEHICLE_CREATE` | — |
| `GET /operator/vehicles/:id` | — | ✅ | `VEHICLE_VIEW` | — |
| `PATCH /operator/vehicles/:id` | — | ✅ | `VEHICLE_UPDATE` | — |
| `POST /operator/vehicles/:id/photos` | — | ✅ | `VEHICLE_UPDATE` | — |
| `POST /operator/vehicles/:id/submit` | — | ✅ | `VEHICLE_UPDATE` | — |
| `POST /operator/vehicles/:id/documents` | — | ✅ | `VEHICLE_DOCUMENT_MANAGE` | — |
| `GET /operator/vehicles/:id/documents` | — | ✅ | `VEHICLE_VIEW` | — |
| `PATCH /operator/vehicles/:id/suspend` | — | ✅ | `VEHICLE_SUSPEND` | — |
| `PATCH /operator/vehicles/:id/deactivate` | — | ✅ | `VEHICLE_DEACTIVATE` | — |
| `GET /vehicles` | — | — | — | ✅ |
| `GET /vehicles/:id` | — | — | — | ✅ |
| `PATCH /vehicles/:id/review` | — | — | — | ✅ |
| `PATCH /vehicles/:id/documents/:documentId/review` | — | — | — | ✅ |
| `PATCH /vehicles/:id/suspend` | — | — | — | ✅ |
| `PATCH /vehicles/:id/deactivate` | — | — | — | ✅ |
| `PATCH /vehicles/:id/reinstate` | — | — | — | ✅ |
| `PATCH /vehicles/:id/reactivate` | — | — | — | ✅ |
| Driver vehicle mutation routes | ❌ removed | — | — | — |

---

## 5. Cross-Operator isolation

- Operator/Fleet Manager vehicle routes never accept `operatorId` from the body or query.
- The Operator is resolved from the authenticated owner or active membership.
- Fetching another Operator's vehicle returns `404`, not `403`, to avoid ID probing.
- An Administrator may list vehicles for a specific Operator through the admin `operatorId`
  filter.
- `PATCH /vehicles/:id/review` remains an Admin route; an Operator cannot approve its own vehicle.

---

## 6. What a Fleet Manager cannot do

A Fleet Manager cannot gain extra access by having a role:

- cannot approve or reject a vehicle;
- cannot verify or reject a document;
- cannot act for another Operator;
- cannot act with a suspended or removed membership;
- cannot act if the Operator is not approved;
- cannot bypass the `VEHICLE_*` permission checks.
