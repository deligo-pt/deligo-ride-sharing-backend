# Admin Panel: User Management and Account Status

For the Admin and Super Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The `ADMIN` role alone grants nothing: each route below names an `admin:*` permission, and an `ADMIN`
without it gets `403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes every permission check. Some
actions also need a step-up token in `X-Step-Up-Token` ([step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)), for `SUPER_ADMIN` too.

## 1. Read your own admin profile

`GET /api/v1/profile/me` works for an Admin, but returns `profile: null`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "u6...",
    "email": "admin@deligo.test",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "Admin",
    "lastName": "User",
    "role": "ADMIN",
    "countryCode": null,
    "avatar": null,
    "preferredLanguage": "en",
    "profile": null
  }
}
```

There is no Admin profile update route. `PATCH /profile/me` returns
`400 PROFILE_UPDATE_FAILED`. Use the Admin invitation and status routes for account management.

## 2. List users

### `GET /api/v1/users`

Permission: `admin:user:view`.

Query:

| Field | Rules |
|---|---|
| `role` | `CUSTOMER` or `DRIVER` only when supplied |
| `status` | `ACTIVE`, `SUSPENDED`, `PENDING_VERIFICATION`, `DEACTIVATED` |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

If `role` is omitted, every role is listed, but the role-specific `driverProfile` and
`customerProfile` blocks are only populated when `role` is `DRIVER` or `CUSTOMER`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Users retrieved successfully",
  "data": {
    "users": [
      {
        "id": "u1...",
        "email": "driver.ready@deligo.test",
        "phone": null,
        "firstName": "Ready",
        "lastName": "Driver",
        "role": "DRIVER",
        "status": "ACTIVE",
        "fcmToken": null,
        "driverProfile": {
          "id": "d1...",
          "licenseNumber": "DL-123456",
          "kycStatus": "APPROVED",
          "isAvailable": false,
          "averageRating": 4.9,
          "totalRides": 120,
          "vehicle": {
            "brand": "Toyota",
            "model": "Corolla",
            "licensePlate": "AA-12-BB",
            "vehicleType": "Sedan",
            "vehicleClass": "COMFORT",
            "approvalStatus": "APPROVED"
          }
        }
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

The user fields are `id`, `email`, `phone`, `firstName`, `lastName`, `role`, `status`, `fcmToken`.
`driverProfile` also has `licenseNumber`, `kycStatus`, `isAvailable`, `averageRating`, `totalRides`
and a flat `vehicle` (or `null`). `customerProfile` has `id`, `totalRides`, `averageRating`,
`homeAddress`.

## 3. Change an account status

### `PATCH /api/v1/users/:userId/status`

The permission depends on the **target's** role and the new status (`SUSPENDED` = suspend, `ACTIVE` =
reactivate, `DEACTIVATED` = deactivate):

| Target | Suspend | Reactivate | Deactivate |
|---|---|---|---|
| Customer | `admin:customer:suspend` (step-up) | `admin:customer:reactivate` | `admin:customer:deactivate` (step-up) |
| Driver | `admin:driver:suspend` (step-up) | `admin:driver:reactivate` | `admin:driver:deactivate` (step-up) |
| TVDE Operator | `admin:operator:suspend` (step-up) | `admin:operator:reactivate` (step-up) | `admin:operator:deactivate` (step-up) |
| Fleet Manager | `admin:fleet-manager:suspend` | `admin:fleet-manager:reactivate` | `admin:user:deactivate` (step-up `PRIVILEGED_ACCOUNT_DEACTIVATION`) |
| Admin, Super Admin | `admin:account:manage-status` (`SUPER_ADMIN` only, step-up) | same | same |

Unless stated otherwise the step-up scope is `ACCOUNT_SECURITY_CHANGE`. For administrator targets use
`ADMIN_PERMISSION_CHANGE` or `PRIVILEGED_ACCOUNT_DEACTIVATION`.

```json
{
  "status": "SUSPENDED",
  "reason": "Compliance review"
}
```

`status` is `ACTIVE`, `SUSPENDED` or `DEACTIVATED`. `reason` is optional, maximum 500 characters.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User status updated successfully",
  "data": {
    "id": "u1...",
    "email": "driver.ready@deligo.test",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

Rules:

| Rule | Result |
|---|---|
| You cannot change your own status | `403` |
| Only a `SUPER_ADMIN` can change another administrator | `403` for `ADMIN` |
| The last active `SUPER_ADMIN` cannot be suspended/deactivated | `403` |
| Setting the status it already has | `400` |
| `ACTIVE` only lifts a suspension or deactivation | `400` for a pending account |
| `SUSPENDED`/`DEACTIVATED` | All sessions revoked immediately |
| A Driver leaving `ACTIVE` | Switched offline; future dispatch blocked |
| A Driver returning to `ACTIVE` | Restored only if KYC and documents allow; otherwise sent back to review |
| An Operator returning to `ACTIVE` | Restored to its previous onboarding state, not past review |

The service writes `previousStatus` so an unblock/restore can return to the prior standing. `ACTIVE`
does not approve a pending account; approval is a KYC/invitation decision.

## 4. Block and unblock a Driver or Operator

These routes are KYC-scoped and accept only `DRIVER` or `TVDE_OPERATOR` users.

### `PATCH /api/v1/kyc/:userId/block-user`

Permission: `admin:driver:suspend` or `admin:operator:suspend` (by target), step-up
`ACCOUNT_SECURITY_CHANGE`.

No body.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver blocked successfully",
  "data": {
    "message": "Driver blocked successfully",
    "userId": "u1...",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

- Driver: sets account `SUSPENDED`, `kycStatus: SUSPENDED`, current document set `SUSPENDED`, driver
  offline, all sessions revoked.
- Operator: sets account and Operator `SUSPENDED`, stores previous status, all sessions revoked.
- `400` if already blocked.
- `403` if you try to block yourself.
- `400` for any other role.

`reconciliationRequired` and `note` may appear when the previous state could not be recorded.

### `PATCH /api/v1/kyc/:userId/unblock-user`

Permission: `admin:driver:reactivate`, or `admin:operator:reactivate` with step-up
`ACCOUNT_SECURITY_CHANGE`.

No body. Restores the previous state.

- Driver: restores KYC/document/account if the previous values are known; if not, returns the Driver
  to `PENDING_VERIFICATION` / `UNDER_REVIEW` and adds `reconciliationRequired: true` and a `note`.
- Operator: restores the previous Operator status (or `DRAFT`) and account status.
- `400` if not blocked.

A restored account may still be `PENDING_VERIFICATION` if KYC/documents were not both approved. Show
the returned `note`.

## 5. Status effects on notifications and sessions

| Action | Notification | Sessions |
|---|---|---|
| Suspend | `SECURITY` "Account suspended" with reason | Revoked |
| Deactivate | `SECURITY` "Account deactivated" with reason | Revoked |
| Reactivate | `SECURITY` "Account reactivated" | New sign-in required |
| KYC block | `SECURITY` "Account Blocked" | Revoked |
| KYC unblock | `SECURITY` "Account Unblocked" | New sign-in required |

A ride that is already `IN_PROGRESS` is not cancelled by an account status change: the Driver finishes
it, then stays offline. A ride assigned to that Driver but **not started** (`DRIVER_ASSIGNED`,
`DRIVER_ARRIVING`, `DRIVER_ARRIVED`) is released back to `SEARCHING` for another Driver.

## 6. Admin and Super Admin differences

| Action | ADMIN | SUPER_ADMIN |
|---|---|---|
| List users | With permission | Yes |
| Change Customer/Driver/Operator status | With permission | Yes |
| Change another Admin's status | No | Yes |
| Change a Super Admin's status | No | Yes, unless last active Super Admin |
| Invite `ADMIN` | No | Yes |
| Invite `SUPER_ADMIN` | No | Yes |
| Block/unblock Driver/Operator | With permission | Yes |

## 7. Errors

| Status | `code` / message | Cause | What to do |
|---|---|---|---|
| `400` | `BAD_REQUEST` | Already in that status; pending account set to ACTIVE; invalid block/unblock | Show message |
| `400` | `User is already blocked.` | Block again | Reload |
| `400` | `User is not currently blocked.` | Unblock a non-blocked account | Reload |
| `403` | `RBAC_PERMISSION_DENIED` | Missing `admin:*` permission (including an `ADMIN` changing an administrator) | Hide or disable the action |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Missing or wrong step-up token | Ask for the code, retry once |
| `403` | `FORBIDDEN` | Self-change; last Super Admin | Show message |
| `403` | `You cannot block your own account.` | Self-block | Hide action |
| `404` | `NOT_FOUND` | User/session not found | Reload |
| `422` | `VALIDATION_ERROR` | Bad status/reason/id | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests | Wait |
