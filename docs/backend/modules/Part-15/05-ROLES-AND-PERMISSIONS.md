# 05 - Roles & Permissions

## Role matrix

| Role | Capability | Enforcement |
|---|---|---|
| `DRIVER` | Submit own GPS updates; read own current/status; update preference | JWT/session + DRIVER role; driver resolved from token User.id → `DriverProfile.id`; own-only by construction |
| `CUSTOMER` | View/track live location only for own Ride | JWT/session + CUSTOMER; resource ownership checked against `Ride.customerProfile.userId`; tracking session active; denied joins counted/audited |
| `TVDE_OPERATOR` | List/read current locations of associated Drivers | `authenticate`, `authorize('TVDE_OPERATOR')`, `requireOperatorScope()` (approved Operator, own operatorId); active `DriverOperatorAssociation` required; no history endpoint |
| `FLEET_MANAGER` | List/read current locations of associated Drivers | Active `OperatorMember` under approved Operator, `DRIVER_VIEW` permission, `X-Operator-Id` when multiple memberships; active association required; no history access merely from general Driver permission |
| `ADMIN` | Authorized current locations, history (stricter), monitoring, geofence config | Admin permission codes from registry; every access audited via `AdminAuditService` |
| `SUPER_ADMIN` | Same platform access, auditable | Implicit catalogue authority, still audited; step-up enforced for Tier 2 history access |

## Admin permission codes (`admin-permission-catalogue.ts`)

- `admin:driver-location:view` — T1, data-access log; current locations / list.
- `admin:driver-location:history-view` — T2, data-access log, step-up `SENSITIVE_DATA_ACCESS`;
  historical Driver location records.
- `admin:location:monitoring-view` — T1; monitoring metrics/health snapshot.
- `admin:geofence:view` — T1; read geofence records.
- `admin:geofence:manage` — T2, step-up `PLATFORM_CONFIG_CHANGE`; create/update geofences.

## Socket.IO authorization

- Every connection uses `verifyAccessToken`, session activity check, account-usability checks and
  Driver/Customer profile resolution.
- Driver joins only `driver:{driverProfileId}` (server-derived) and own rooms.
- Customer joins `customer:{customerProfileId}` (server-derived) and `ride:{rideId}` only through
  `ride:tracking:join` after ownership/assignment/status/session checks.
- Operator/Fleet Manager join `operator:{operatorId}` only for approved/active authorized
  memberships with `DRIVER_VIEW`.
- Tracking room membership is removed on completion/cancellation/reassignment; previous Customers
  cannot receive later updates.

## Audit logging

- Admin access/history/monitoring/geofence actions use `AdminAuditService.record` (`AdminAuditLog`)
  with module `location`, identifiers/filter/count summaries only (never coordinates).
- Operator/Fleet Manager location reads use platform `AuditLog` via `recordLocationAudit` with
  actor/operator/permission/count metadata (never coordinates).
- Application logs and monitoring output forbid raw latitude/longitude (`location.observability.ts`).
