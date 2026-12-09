# TVDE Operator Panel: IMT Licence and Fleet Managers

For the Operator panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. IMT licence dates

### `PATCH /api/v1/operator/licence`

Requires a `TVDE_OPERATOR` token. Available before and after approval.

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z"
}
```

| Field | Rule |
|---|---|
| `licenceExpiresAt` | Required; future; after `licenceIssuedAt` |
| `licenceIssuedAt` | Optional; omitted keeps the stored value; cannot be in the future |

Requires an existing `imtLicenceNumber`; otherwise `400 BAD_REQUEST`.

`200` returns the flat `TvdeOperator` row:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "IMT licence dates updated successfully",
  "data": {
    "id": "o9b8...",
    "userId": "u4...",
    "tradingName": "Deligo Urban",
    "legalCompanyName": "Deligo Urban Lda",
    "imtLicenceNumber": "IMT-12345",
    "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
    "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
    "status": "APPROVED",
    "updatedAt": "2026-12-10T10:00:00.000Z"
  }
}
```

An expired licence blocks dispatch for every Driver associated with the Operator, even when the
association is `ACTIVE`. A missing expiry also blocks new association activation.

## 2. Fleet Managers: creation is not an API

There is **no** endpoint that creates, invites, removes or suspends a Fleet Manager.

| Action | API |
|---|---|
| Create a Fleet Manager account | **Not available** |
| Invite a Fleet Manager | **Not available** |
| Remove a Fleet Manager | **Not available** |
| List existing members | `GET /operator/members` |
| Replace a member's permissions | `PATCH /operator/members/:memberId/permissions` |

A Fleet Manager account must be provisioned outside this HTTP API, for example by an internal
provisioning process or the development seed. The frontend must not show a "Create Fleet Manager"
form. If the product needs one, it requires a new backend endpoint.

A provisioned Fleet Manager signs in with `POST /api/v1/auth/fleet-manager/login` (or the shared
`/auth/login` with `X-Auth-Portal: operator`) and must have an `ACTIVE` membership.

## 3. List members

### `GET /api/v1/operator/members`

Operator owner only (`TVDE_OPERATOR`). A Fleet Manager gets `403 FORBIDDEN`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fleet Manager memberships retrieved successfully",
  "data": {
    "members": [
      {
        "id": "m1...",
        "status": "ACTIVE",
        "permissions": [
          "DRIVER_VIEW",
          "DRIVER_INVITE",
          "ASSOCIATION_REVIEW"
        ],
        "invitedAt": "2026-12-01T09:00:00.000Z",
        "activatedAt": "2026-12-01T09:05:00.000Z",
        "suspendedAt": null,
        "suspensionReason": null,
        "removedAt": null,
        "removalReason": null,
        "user": {
          "id": "u7...",
          "firstName": "Rui",
          "lastName": "Costa",
          "email": "rui@example.com",
          "phone": null,
          "role": "FLEET_MANAGER",
          "status": "ACTIVE"
        }
      }
    ],
    "total": 1
  }
}
```

Member statuses: `PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED`. Historical `REMOVED` rows are returned.
There is no pagination or `meta` on this endpoint.

## 4. Replace permissions

### `PATCH /api/v1/operator/members/:memberId/permissions`

Operator owner only.

```json
{
  "permissions": [
    "DRIVER_VIEW",
    "DRIVER_INVITE",
    "ASSOCIATION_REVIEW",
    "VEHICLE_VIEW"
  ]
}
```

The array **replaces** the current set. It cannot contain duplicates. It has at most 19 entries.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fleet Manager permissions updated successfully",
  "data": {
    "member": {
      "id": "m1...",
      "status": "ACTIVE",
      "permissions": [
        "DRIVER_VIEW",
        "DRIVER_INVITE",
        "ASSOCIATION_REVIEW",
        "VEHICLE_VIEW"
      ],
      "user": {
        "id": "u7...",
        "firstName": "Rui",
        "lastName": "Costa",
        "email": "rui@example.com",
        "phone": null,
        "role": "FLEET_MANAGER",
        "status": "ACTIVE"
      }
    }
  }
}
```

- `404 NOT_FOUND` if the member is not under this Operator.
- `400 BAD_REQUEST` if the member is `REMOVED`.
- `422 VALIDATION_ERROR` for duplicates, too many entries or an unknown permission.

### Standard permission set

| Permission | Allows |
|---|---|
| `DRIVER_VIEW` | List Drivers, associations, eligibility |
| `DRIVER_INVITE` | Create association invitations and update contracts |
| `ASSOCIATION_REVIEW` | Confirm/reject pending associations and update contracts |
| `ASSOCIATION_SUSPEND` | Suspend an active association |
| `ASSOCIATION_REINSTATE` | Reinstate a suspended association |
| `ASSOCIATION_TERMINATE` | Request termination |
| `ASSOCIATION_TERMINATION_CONFIRM` | Confirm/decline a termination request |
| `VEHICLE_VIEW` | List/read vehicles |
| `VEHICLE_CREATE` | Create a vehicle |
| `VEHICLE_UPDATE` | Update vehicle details/photos/submit |
| `VEHICLE_DOCUMENT_MANAGE` | Add/replace vehicle documents |
| `VEHICLE_SUSPEND` | Suspend a vehicle |
| `VEHICLE_DEACTIVATE` | Deactivate a vehicle |
| `ASSIGNMENT_VIEW` | List assignments/candidates/history |
| `ASSIGNMENT_CREATE` | Create an assignment |
| `ASSIGNMENT_UPDATE` | Change/reassign an assignment |
| `ASSIGNMENT_SUSPEND` | Suspend an assignment |
| `ASSIGNMENT_REACTIVATE` | Reactivate an assignment |
| `ASSIGNMENT_TERMINATE` | Terminate an assignment |

The database enum also defines `ASSOCIATION_MANAGE`, `CONTRACT_UPLOAD` and `CONTRACT_ACCEPT`. They
are not part of the standard 19-value grant set shown above; the permission route's validator accepts
the `FleetManagerPermission` enum, but the documented UI set is the 19 rows.

## 5. Permission boundaries

| Actor | Can manage members? | Access basis |
|---|---|---|
| `TVDE_OPERATOR` owner | Yes | Implicitly has every permission |
| `FLEET_MANAGER` | No | Only an `ACTIVE` membership with granted permissions |
| `ADMIN` | No | Admin association routes only; cannot confirm on the Operator's behalf |

An old token cannot keep access after a role change, membership removal or permission change: the
service re-reads the membership and permissions on every request.

## 6. Fleet Manager login

`POST /api/v1/auth/fleet-manager/login`

```json
{
  "email": "fleet.manager@deligo.test",
  "password": "Fleet@123",
  "rememberMe": true
}
```

The account must have an `ACTIVE` membership. A `PENDING`, `SUSPENDED` or `REMOVED` membership gets
`403 FORBIDDEN` at sign-in.

## 7. Errors

| Status | `code` / message | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` | No licence number; bad licence ordering; removed member; invalid permission set |
| `403` | `FORBIDDEN` | Not owner; member not active; Fleet Manager calling owner route |
| `404` | `NOT_FOUND` | Operator/member not found |
| `409` | `CONFLICT` | Licence state conflict |
| `422` | `VALIDATION_ERROR` | Bad dates, duplicate permissions, unknown permission |
