# Part 10 — Roles & Permissions

Part 10 adds **no new permission and no new route**. It changes who is *blocked* and what existing
roles can *see* about dispatch restrictions.

## 1. Roles

| Role | Relationship to dispatch integration |
|---|---|
| `DRIVER` | Subject of the verdict. Go-online is blocked while not `ELIGIBLE`; reads own verdict. |
| `ADMIN` / `SUPER_ADMIN` | Global read of verdicts and audit, including dispatch restriction actions. |
| `TVDE_OPERATOR` | Reads Drivers in its own fleet, including dispatch audit, with `DRIVER_VIEW`. |
| `FLEET_MANAGER` | Same Operator read access, only with an `ACTIVE` membership and `DRIVER_VIEW`. |
| `CUSTOMER` | No access. Booking is unaffected except that ineligible Drivers are not offered. |

## 2. Who is blocked

| Actor | Blocked action | Result |
|---|---|---|
| `DRIVER` (not eligible) | `PATCH /profile/me { isAvailable: true }` | `403 DRIVER_NOT_ELIGIBLE` |
| `DRIVER` (not eligible) | Being a dispatch candidate | Excluded silently (no offer) |
| `DRIVER` (not eligible) | Ride acceptance | `403 DRIVER_NOT_ELIGIBLE` (unchanged, Part 2) |
| `DRIVER` (eligible) | Going offline | Allowed |

The block applies to `NOT_ELIGIBLE`, `TEMPORARILY_BLOCKED` and `ELIGIBILITY_REVIEW`. It never
cancels an active ride.

## 3. Endpoint matrix (visibility)

No Part 10 route exists. The following existing routes expose the restriction:

| Endpoint | Operator owner | Fleet Manager | Admin | Driver |
|---|---|---|---|---|
| `GET /drivers/me/eligibility` | — | — | — | ✅ (own) |
| `GET /admin/driver-eligibility/:id` | — | — | ✅ | — |
| `GET /admin/driver-eligibility/:id/audit` | — | — | ✅ | — |
| `GET /operator/driver-eligibility/:id` | ✅ | `DRIVER_VIEW` | — | — |
| `GET /operator/driver-eligibility/:id/audit` | ✅ | `DRIVER_VIEW` | — | — |

The audit `action` filter accepts the four Part 10 actions for both Admin and Operator routes.

## 4. Operator scope

- The Operator is resolved from the owner account or an active membership.
- Operator routes never accept `operatorId` from the body or query.
- A Driver is visible only while the association is `ACTIVE`, `SUSPENDED` or
  `TERMINATION_REQUESTED`.
- Another Operator's Driver answers `404`, not `403`.

## 5. Actor on dispatch audit rows

The four dispatch actions are written with `actorRole = 'SYSTEM'` and no `actorId`. They describe a
system-driven transition, not a human management action. Human actions (recheck, override) keep
their Part 9 actor attribution.

## 6. Expected authorization failures

| Situation | Response |
|---|---|
| Wrong role | `403 FORBIDDEN` |
| Fleet Manager without an active membership | `403 FORBIDDEN` |
| Fleet Manager without `DRIVER_VIEW` | `403 FORBIDDEN` |
| Another Operator's Driver | `404 NOT_FOUND` |
| Customer calling an eligibility route | `403 FORBIDDEN` |
| Driver calling an Admin/Operator route | `403 FORBIDDEN` |
