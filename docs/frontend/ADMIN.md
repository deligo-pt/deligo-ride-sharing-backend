# Admin Panel

Postman folder: **06 - Admin Panel** (sign-in: *01 - Shared Authentication > Password sign-in*, `portal=admin`). Everything on this page can also be done by a **Super Admin** ([SUPER-ADMIN.md](SUPER-ADMIN.md)).

## A. Overview

- **Purpose:** the back office: review Drivers and Operators (KYC / onboarding), review vehicles, manage users, promotions, pricing, support, safety and notifications, and read analytics.
- **Role:** `ADMIN` (and `SUPER_ADMIN`, who satisfies every Admin route).
- **Authentication:** Bearer access token + `X-Auth-Portal: admin`.

## B. Authentication flow

| Step | API |
|---|---|
| Receive invitation | An existing Admin calls `POST /auth/admin/create`; the e-mail contains a one-time token (valid 24 h). |
| Set password | `POST /auth/admin/set-password` with `{ token, password }`. |
| Lost invitation | `POST /auth/admin/resend-invite` (always `200`, same message for every address). |
| Sign in | `POST /auth/login` + `X-Auth-Portal: admin` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: admin` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_admin`. Admins are never self-registered.
- Admin and Super Admin both sign in through the `admin` portal; read `data.user.role` to know which one.

## C. API reference

### Invite an administrator

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/create` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Administrator invitations › Invite an administrator |

Creates a PENDING administrator and e-mails an invitation link (valid 24 hours). Admins are never self-registered. An ADMIN may invite `ADMIN`s; only a SUPER_ADMIN may invite another `SUPER_ADMIN` (see the Super Admin folder). Use an **unused** e-mail in `inviteEmail`. The invitation token is only in the e-mail (local dev: the server log) - copy it into `adminInviteToken`.

**Request body**

```json
{
  "firstName": "Marta",
  "lastName": "Ferreira",
  "email": "new.admin@example.com",
  "role": "ADMIN"
}
```

- `role`: `ADMIN` (default) | `SUPER_ADMIN`.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Admin invitation sent successfully",
  "data": {
    "user": {
      "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
      "email": "new.admin@example.com",
      "firstName": "Marta",
      "lastName": "Ferreira",
      "role": "ADMIN",
      "status": "PENDING_VERIFICATION",
      "isEmailVerified": false
    },
    "message": "Admin created. Invitation link sent to email."
  }
}
```

> **Note:** `user` is the sanitized user (same fields as the sign-in `user`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Only a SUPER_ADMIN can create another SUPER_ADMIN. |
| 409 | `CONFLICT` | A user with this e-mail already exists. |
| 500 | `EMAIL_DELIVERY_FAILED` | The invitation e-mail could not be delivered. |
| 429 | `RATE_LIMIT_EXCEEDED` | Auth rate limiter. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Resend an administrator invitation

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/resend-invite` |
| **Authentication** | Public (no access token) |
| **Permission** | None (public) |
| **Headers** | `Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Administrator invitations › Resend an administrator invitation |

Public. Answers `200` with the **same message** for every address (unknown, not an admin, already active, or pending), so it cannot be used to discover accounts. Only a pending admin without a password really receives an e-mail. Counts against the 60-second cooldown / 5 per hour limit for every address.

**Request body**

```json
{
  "email": "new.admin@example.com"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "If a pending administrator account exists for this email, an invitation has been sent.",
  "data": {
    "message": "If a pending administrator account exists for this email, an invitation has been sent."
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown, hourly quota or auth limiter (same for every address). |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Accept invitation - set password

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/set-password` |
| **Authentication** | Public (no access token) |
| **Permission** | None (public) |
| **Headers** | `Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Administrator invitations › Accept invitation - set password |

The invited administrator opens the e-mail link and sets a password. Paste the token into `adminInviteToken` first. The token is single-use. Afterwards sign in with `portal=admin`.

**Request body**

```json
{
  "token": "<token from the invitation e-mail>",
  "password": "N3w!Passw0rd#2"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Admin password set successfully",
  "data": {
    "message": "Password set successfully. You can now log in."
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid or expired invitation token. |
| 422 | `VALIDATION_ERROR` | Weak password. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List users

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/users` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `role` (CUSTOMER \| DRIVER, optional) - The filter accepts only these two roles (anything else is `422`). Without it the list contains **every role**.<br>`status` (ACTIVE \| SUSPENDED \| PENDING_VERIFICATION \| DEACTIVATED, optional) - Filter by account status.<br>`page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100. |
| **Postman** | 06 - Admin Panel › Users › List users |

Paginated list of users. **`role` is optional. Without it the list contains every role**: Customers, Drivers, TVDE Operators, Fleet Managers, Admins and Super Admins. The `role` filter can select only `CUSTOMER` or `DRIVER`; there is no server-side filter for the other roles, so filter the unfiltered list by `role` on the client (the list is paginated). Each row includes the user's `fcmToken` (push token): treat it as sensitive and do not show or log it. Saves the first user's id into `userId` (used by *Change a user's status* and the KYC user actions).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Users retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "users": [
      {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "email": "driver@example.com",
        "role": "DRIVER",
        "status": "ACTIVE"
      }
    ]
  }
}
```

> **Note:** The base user columns are `id`, `email`, `phone`, `firstName`, `lastName`, `role`, `status` and `fcmToken`. A `driverProfile` (with a flat `vehicle`) or `customerProfile` block is added only when the request filters by `role=DRIVER` or `role=CUSTOMER`; an unfiltered list has neither.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `role` / `status` / paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Change a user's status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/:userId/status` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Users › Change a user's status |

Suspends, deactivates or reactivates an account (`userId`). **Check `userId` first**: *List users* saves the first user in the list, and the example body suspends that account. Suspending ends the user's access immediately. Reactivation (`ACTIVE`) only lifts a suspension/deactivation; approving a new account is a KYC decision. You cannot change your own status, and **only a SUPER_ADMIN can change another administrator** (see the Super Admin folder).

**Request body**

```json
{
  "status": "SUSPENDED",
  "reason": "Repeated policy violations"
}
```

- `status`: ACTIVE | SUSPENDED | DEACTIVATED. `reason` (optional, max 500).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User status updated successfully",
  "data": {
    "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "email": "driver@example.com",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Own account; target is an administrator and the caller is not a SUPER_ADMIN; last active SUPER_ADMIN. |
| 400 | `BAD_REQUEST` | Setting `ACTIVE` on an account that is not suspended or deactivated (for example one that is only pending): "Only a suspended or deactivated account can be reactivated here. Accounts waiting for verification are approved through KYC review." |
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | The user already has that status. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Pending reviews (Drivers and Operators)

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/pending` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `role` (DRIVER \| TVDE_OPERATOR, optional) - Omit for both.<br>`page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100. |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Pending reviews (Drivers and Operators) |

The unified review queue: Drivers with submitted KYC and Operators with a submitted application. Saves the first item's `id` as `userId`, used by *Approve / Reject / Block / Unblock*.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending KYC requests retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1,
    "totalPages": 1
  },
  "data": {
    "items": [
      {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com",
        "phone": null,
        "role": "DRIVER",
        "status": "PENDING_VERIFICATION",
        "createdAt": "2026-12-03T09:00:00.000Z",
        "driverProfile": {
          "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
          "licenseNumber": null,
          "licenseExpiresAt": null,
          "kycStatus": "UNDER_REVIEW",
          "createdAt": "2026-12-03T09:00:00.000Z",
          "document": {
            "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
            "verificationStatus": "PENDING"
          },
          "vehicle": null
        },
        "tvdeOperatorProfile": null
      }
    ]
  }
}
```

Each item is a **user** record (`id` is the user id): `id`, `firstName`, `lastName`, `email`, `phone`, `role`, `status`, `createdAt`, plus one of two profile blocks (the other is `null`):

- `driverProfile` (Drivers): `id`, `licenseNumber`, `licenseExpiresAt`, `kycStatus`, `createdAt`, `document` (the document set: `id`, the five `...Url` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`; or `null`) and `vehicle` (`id`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`).
- `tvdeOperatorProfile` (Operators): `id`, `tradingName`, `legalCompanyName`, `imtLicenceNumber`, `nif`, `contactEmail`, `contactPhone`, `status`, `submittedAt`, `createdAt`, `photoUrl` and `documents[]` (the current version of each uploaded document, see [TVDE-OPERATOR.md](TVDE-OPERATOR.md)).

The example shows the document and vehicle blocks shortened. `meta` here also carries `totalPages` (the same number as `totalPage`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `role` or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Approve a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/accept-user` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Approve a Driver / Operator |

Activates the account after a successful review. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC approved successfully",
  "data": {
    "message": "Driver KYC approved successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "ACTIVE"
  }
}
```

`data` is `{ message, userId, role, status }`, and `message` is repeated at the top level. For an Operator the message is "Operator KYC approved successfully". `status` is the account status after the action: `ACTIVE`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 409 | `CONFLICT` | The account is suspended or deactivated: "Cannot approve this account: the account is suspended. It must be unblocked by an administrator first." Unblock it first (*Unblock a Driver / Operator*). |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Unblock a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/unblock-user` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Unblock a Driver / Operator |

Lifts a block placed with *Block*. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver unblocked successfully",
  "data": {
    "message": "Driver unblocked successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "ACTIVE"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator unblocked successfully". `status` is the status the account had before it was blocked (kept when it was suspended); it is `PENDING_VERIFICATION` when no earlier status was kept, so it is not always `ACTIVE`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Block a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/block-user` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Block a Driver / Operator |

Blocks the account (suspends it). You cannot block yourself. `userId` is the **user** id from *Pending reviews*. Only DRIVER and TVDE_OPERATOR accounts can be handled here.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver blocked successfully",
  "data": {
    "message": "Driver blocked successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator blocked successfully". `status` is always `SUSPENDED`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Not a Driver / Operator; nothing submitted yet; already (un)blocked. |
| 403 | `FORBIDDEN` | Blocking your own account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Reject a Driver / Operator

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/:id/reject-user` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Reject a Driver / Operator |

Rejects a submitted application with a reason shown to the applicant (5-500 characters).

**Request body**

```json
{
  "rejectionReason": "The driving licence photo is not readable."
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC rejected successfully",
  "data": {
    "message": "Driver KYC rejected successfully",
    "userId": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "role": "DRIVER",
    "status": "PENDING_VERIFICATION"
  }
}
```

`data` is `{ message, userId, role, status }`. For an Operator the message is "Operator KYC rejected successfully". `status` is always `PENDING_VERIFICATION`: the account stays unapproved until the applicant resubmits.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such user. |
| 409 | `CONFLICT` | The account is suspended or deactivated ("Cannot reject this account: the account is suspended. It must be unblocked by an administrator first."). |
| 400 | `BAD_REQUEST` | Not a Driver / Operator, or nothing submitted yet. |
| 422 | `VALIDATION_ERROR` | `rejectionReason` shorter than 5 characters. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Driver document sets awaiting review

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/pending` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Driver document sets awaiting review |

Driver profiles whose document set is `PENDING`. Not paginated. Saves the first item's `document.id` as `kycDocumentId` (the document set id, **not** the top-level `id`, which is the driver profile id).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending documents retrieved successfully",
  "data": [
    {
      "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "licenseNumber": null,
      "user": {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com",
        "status": "PENDING_VERIFICATION"
      },
      "document": {
        "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
        "verificationStatus": "PENDING"
      }
    }
  ]
}
```

Each item is a **driver profile**: its top-level `id` is the **driver profile id**, not the document set id. Fields: `id`, `licenseNumber`, `user` (`id`, `firstName`, `lastName`, `email`, `status`) and `document` (`id`, the five `...Url` fields, `verificationStatus`, `reviewNote`, `rejectionReason`, `reviewedAt`, `createdAt`, `updatedAt`). The **document set id** to use in *Review a driver document set* is `document.id`. The example shows the `document` block shortened.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### All driver document sets

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/documents/all` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › All driver document sets |

Every driver profile with a document set, any status. Not paginated.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "All documents retrieved successfully",
  "data": []
}
```

> **Note:** Same item shape as *Driver document sets awaiting review*.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Review a driver document set

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/documents/:id/review` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Review a driver document set |

Records a decision on one document set (`kycDocumentId`, the **document** id, not the user id). A reason is required unless approving. The sample body **rejects** the set; send `verificationStatus: APPROVED` to approve it.

**Request body**

```json
{
  "verificationStatus": "REJECTED",
  "rejectionReason": "Selfie is blurry.",
  "reviewNote": "Ask the driver to re-take it."
}
```

- `verificationStatus`: APPROVED | REJECTED | SUSPENDED | TEMPORARILY_BLOCKED. `rejectionReason` required unless APPROVED.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reviewed successfully",
  "data": {
    "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
    "verificationStatus": "REJECTED",
    "rejectionReason": "Selfie is blurry.",
    "reviewNote": "Ask the driver to re-take it."
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such document set. |
| 400 | `BAD_REQUEST` | The set already has that status. |
| 409 | `CONFLICT` | For `APPROVED` or `REJECTED` only: the driver's account is suspended or deactivated ("... the account is suspended. It must be unblocked by an administrator first."). Suspending (`SUSPENDED`, `TEMPORARILY_BLOCKED`) is always allowed. |
| 422 | `VALIDATION_ERROR` | Missing `rejectionReason`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Driver profiles awaiting KYC decision

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/kyc/profiles/pending` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Driver profiles awaiting KYC decision |

Driver profiles with submitted KYC documents. Saves the first profile id as `driverProfileId`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending KYC profiles retrieved successfully",
  "data": {
    "count": 1,
    "profiles": [
      {
        "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
        "licenseNumber": null,
        "kycStatus": "UNDER_REVIEW",
        "isAvailable": false,
        "averageRating": 5,
        "totalRides": 0,
        "createdAt": "2026-12-03T09:00:00.000Z",
        "user": {
          "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
          "firstName": "João",
          "lastName": "Costa",
          "email": "driver@example.com",
          "phone": null,
          "status": "PENDING_VERIFICATION"
        },
        "document": null,
        "vehicle": null
      }
    ]
  }
}
```

Each profile has `id` (the **driver profile id**), `licenseNumber`, `kycStatus` (`UNDER_REVIEW` or `PENDING_DOCS` in this list), `isAvailable`, `averageRating`, `totalRides`, `createdAt`, `user`, `document` (the document set, or `null`) and `vehicle` (`id`, `vehicleClass`, `vehicleType`, `brand`, `model`, `licensePlate`, `approvalStatus`; or `null`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Decide a driver's KYC

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/kyc/profiles/:driverProfileId/review` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › KYC and onboarding review › Decide a driver's KYC |

Approves or rejects the Driver's KYC (`driverProfileId`). A rejection needs a 10-500 character reason.

**Request body**

```json
{
  "kycStatus": "APPROVED",
  "reviewNote": "All documents verified."
}
```

- `kycStatus`: APPROVED | REJECTED. `rejectionReason` (10-500 chars) is required when REJECTED.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC reviewed successfully",
  "data": {
    "document": {
      "id": "e3f4a5b6-c7d8-4e9f-8a1b-2c3d4e5f6071",
      "verificationStatus": "APPROVED",
      "reviewNote": "All documents verified.",
      "rejectionReason": null
    },
    "profile": {
      "id": "f4a5b6c7-d8e9-4f0a-9b2c-3d4e5f607182",
      "kycStatus": "APPROVED",
      "isAvailable": false,
      "vehicle": null
    }
  }
}
```

`data` is `{ document, profile }`. `document` is the full document-set row after the decision. `profile` has the same fields as an item of *Driver profiles awaiting KYC decision* (`user`, `document` and the flattened `vehicle` included), read after the update. Both examples above are shortened.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such driver profile. |
| 400 | `BAD_REQUEST` | The driver has not submitted documents. |
| 409 | `CONFLICT` | The driver's account is suspended or deactivated ("... the account is suspended. It must be unblocked by an administrator first."). |
| 422 | `VALIDATION_ERROR` | `rejectionReason` missing/too short for a rejection. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List vehicles

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/vehicles` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `status` (PENDING_REVIEW \| APPROVED \| REJECTED \| SUSPENDED, optional) - Filter by approval status. Not paginated. |
| **Postman** | 06 - Admin Panel › Vehicle review › List vehicles |

All vehicles, newest first. Saves the first vehicle's id as `vehicleId`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicles retrieved successfully",
  "data": [
    {
      "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
      "approvalStatus": "PENDING_REVIEW",
      "licensePlate": "AA-12-BB",
      "driverProfile": null
    }
  ]
}
```

> **Note:** Vehicle rows have the same fields as *Register my vehicle* (Driver panel).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 400 | `DATABASE_VALIDATION_ERROR` | `status` is not one of the four values. The query value is not validated by the API, so a wrong value is refused by the database layer with this `400`, not with `422`. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Approve / reject / suspend a vehicle

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/vehicles/:id/review` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Vehicle review › Approve / reject / suspend a vehicle |

Decides on a vehicle (`vehicleId`). `adminNote` is required for REJECTED / SUSPENDED. The Driver is notified.

**Request body**

```json
{
  "approvalStatus": "APPROVED"
}
```

- `approvalStatus`: APPROVED | REJECTED | SUSPENDED; `adminNote` required unless APPROVED.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle reviewed successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "approvalStatus": "APPROVED",
    "adminNote": null,
    "reviewedAt": "2026-12-03T10:00:00.000Z"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such vehicle. |
| 400 | `BAD_REQUEST` | The vehicle already has that status. |
| 422 | `VALIDATION_ERROR` | `adminNote` missing for a rejection / suspension. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Cancel any ride

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/rides/:id/admin-cancel` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Rides › Cancel any ride |

Cancels a ride (`rideId`) that is not finished. The reason is recorded (5-500 characters).

**Request body**

```json
{
  "reason": "Cancelled by support after the customer called."
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride cancelled successfully",
  "data": {
    "id": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
    "status": "CANCELLED",
    "cancellationReason": "ADMIN_CANCELLED: Cancelled by support after the customer called.",
    "cancelledAt": "2026-12-03T09:20:00.000Z",
    "promoDiscount": "0"
  }
}
```

`data` is **the ride object itself**, not wrapped in `{ ride }` like the other ride endpoints (the customer and driver cancel returns `data.ride`). It is the full ride row (the same fields as the ride in [Update ride status](DRIVER.md#update-ride-status)); the example shows some of them. The stored `cancellationReason` is your reason with the prefix `ADMIN_CANCELLED: `.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 409 | `CONFLICT` | The ride is already COMPLETED / CANCELLED. |
| 422 | `VALIDATION_ERROR` | Reason shorter than 5 characters. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Run the recurring-rides scheduler now

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/recurring/evaluate` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Rides › Run the recurring-rides scheduler now |

Manually triggers the evaluation that turns due recurring profiles into scheduled rides. It normally runs on a timer. No body.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring rides evaluated successfully",
  "data": {
    "evaluated": 4,
    "scheduled": 2,
    "skipped": 1,
    "errors": 1
  }
}
```

All four values are counts: the active recurring profiles that were evaluated, the scheduled rides created, the profiles skipped (nothing due, no customer profile, or a matching ride already exists), and the profiles that failed.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Create a promo code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/promotions` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Promotions › Create a promo code |

Creates a promo code. Required: `code` (stored upper-case), `discountType` (`FLAT` or `PERCENTAGE`), `discountValue`, `maxGlobalUses`, `validFrom` and `validUntil` (after `validFrom`). Optional: `maxDiscountCap` (`PERCENTAGE` only), `minRideValue` (default 0) and `isActive` (default `true`). Nothing is generated by the server. A duplicate code returns `409`. Saves `promoId` and `promoCode`.

**Request body**

```json
{
  "code": "WELCOME10",
  "discountType": "PERCENTAGE",
  "discountValue": 10,
  "maxDiscountCap": 5,
  "minRideValue": 3,
  "maxGlobalUses": 100,
  "validFrom": "2026-12-04T00:00:00Z",
  "validUntil": "2027-01-04T00:00:00Z",
  "isActive": true
}
```

- `discountType`: FLAT | PERCENTAGE. `maxDiscountCap` is only allowed for PERCENTAGE.
- `validUntil` must be after `validFrom`. `code` is upper-cased.

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Promo code created successfully",
  "data": {
    "promoCode": {
      "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
      "code": "WELCOME10",
      "discountType": "PERCENTAGE",
      "discountValue": 10,
      "maxDiscountCap": 5,
      "minRideValue": 3,
      "maxGlobalUses": 100,
      "validFrom": "...",
      "validUntil": "...",
      "isActive": true
    }
  }
}
```

Promo responses also carry the other columns of the record: `currentUses` (how many times the code has been used so far, `0` for a new code), `isDeleted`, `deletedAt` and `createdAt`. The example above shows only some of them. `POST /promotions` and `GET /promotions` return them in the same way.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | The code already exists. |
| 422 | `VALIDATION_ERROR` | Date order, cap on a FLAT discount, non-positive value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List promo codes

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/promotions` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `page` (integer, optional) - Default 1.<br>`limit` (integer, optional) - Default 20, max 100. |
| **Postman** | 06 - Admin Panel › Promotions › List promo codes |

Paginated promo codes.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promotions retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "promotions": [
      {
        "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
        "code": "WELCOME10",
        "isActive": true
      }
    ]
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Activate / deactivate a promo code

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/promotions/:id` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Promotions › Activate / deactivate a promo code |

Turns a promo code (`promoId`) on or off. This is the only field that can be changed after creation.

**Request body**

```json
{
  "isActive": false
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promotion updated successfully",
  "data": {
    "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
    "code": "WELCOME10",
    "isActive": false
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such promo code. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update a support ticket

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/support/admin/tickets/:id` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Support and safety › Update a support ticket |

Changes the status and/or priority of a ticket (`ticketId`, from *Create a support ticket* in Shared Resources).

**Request body**

```json
{
  "status": "IN_PROGRESS",
  "priority": "HIGH"
}
```

- `status`: OPEN | IN_PROGRESS | RESOLVED. `priority`: LOW | MEDIUM | HIGH | CRITICAL. Both optional.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support ticket updated successfully",
  "data": {
    "id": "<ticket id>",
    "userId": "<user id>",
    "rideId": null,
    "subject": "...",
    "description": "...",
    "type": "...",
    "status": "IN_PROGRESS",
    "priority": "HIGH",
    "adminId": "<admin user id>",
    "isDeleted": false,
    "deletedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:30:00.000Z",
    "user": { "id": "<user id>", "firstName": "Ana", "lastName": "Silva", "email": "ana@example.com" },
    "admin": { "id": "<admin user id>", "firstName": "Rui", "lastName": "Costa", "email": "admin@example.com" }
  }
}
```

`data` is the ticket record with two extra objects: `user` (the ticket's owner) and `admin` (the admin who handles it, `null` until one is set; each has `id`, `firstName`, `lastName`, `email`). If the ticket had no admin yet, this call sets you as its admin. The owner is notified when the status becomes `RESOLVED`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ticket. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Active SOS alerts

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/safety/sos/active` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Support and safety › Active SOS alerts |

Open SOS alerts. Saves the first alert id as `alertId`. (New alerts also arrive live on the `admin_security_desk` Socket.IO room - not covered by Postman.)

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Active safety alerts retrieved successfully",
  "data": {
    "alerts": [
      {
        "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
        "status": "ACTIVE"
      }
    ],
    "total": 1
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Resolve an SOS alert

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/safety/sos/:id/resolve` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Support and safety › Resolve an SOS alert |

Closes an alert (`alertId`) as resolved or as a false alarm.

**Request body**

```json
{
  "status": "RESOLVED",
  "notes": "Customer confirmed safe by phone."
}
```

- `status`: RESOLVED | FALSE_ALARM. `notes`: 3-500 characters.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Safety alert resolved successfully",
  "data": {
    "alert": {
      "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
      "status": "RESOLVED"
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such alert. |
| 400 | `BAD_REQUEST` | The alert was already resolved or dismissed. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Broadcast a notification

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/notifications/broadcast` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Notifications › Broadcast a notification |

Sends an in-app/push notification to a whole role (or everyone). **Use only against a local database** - it notifies every matching user.

**Request body**

```json
{
  "title": "Scheduled maintenance",
  "message": "The app will be unavailable tonight at 02:00.",
  "targetRole": "DRIVER"
}
```

- `targetRole`: CUSTOMER | DRIVER | TVDE_OPERATOR | FLEET_MANAGER | ALL. `title` max 100, `message` max 500.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification broadcast successfully",
  "data": {
    "success": true,
    "targetRole": "DRIVER",
    "recipientCount": 12,
    "status": "PROCESSING"
  }
}
```

The call returns at once; **delivery runs in the background** after the response, so `status: "PROCESSING"` does not mean it has finished and no delivery result is returned. `recipientCount` is the number of **ACTIVE** (not deleted) users with the chosen role at that moment. `targetRole: "ALL"` means `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` and `FLEET_MANAGER`; administrators are not included.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `targetRole` or too-long text. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Send a test SMS

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/notifications/test-sms` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Notifications › Send a test SMS |

**Sends a real SMS** when an SMS provider is configured. Run it only against a local backend whose SMS provider is disabled (the local test helpers block it) and never with a real person's number.

**Request body**

```json
{
  "phone": "+351910000000",
  "message": "DeliGo test message"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "SMS dispatched successfully",
  "data": {
    "message": "SMS request dispatched to +351910000000"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | `phone` or `message` missing. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Dashboard summary

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/dashboard` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Dashboard summary |

Platform summary: ride volumes by final status, revenue figures, customer and driver counts.

**`platformCommission` here is a fixed 20% of `totalRevenue`.** It does not use the pricing rules. The *Financial ledger summary* calculates the commission per ride from each vehicle type's `adminFeePercentage` (20% by default), so the two figures can differ once a pricing rule uses another percentage, and they also cover different rides when the ledger is limited to a date range. `totalRevenue` and `averageRideValue` are over all completed rides, and `totalCustomers` counts every Customer account.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Dashboard summary retrieved successfully",
  "data": {
    "rideVolumes": {
      "COMPLETED": 0,
      "CANCELLED": 0,
      "EMERGENCY": 0
    },
    "financials": {
      "totalRevenue": 0,
      "platformCommission": 0,
      "averageRideValue": 0
    },
    "ecosystem": {
      "totalCustomers": 0,
      "totalActiveDrivers": 0
    }
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Trends over time

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/trends` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `interval` (DAILY \| WEEKLY \| MONTHLY, required) - Bucket size.<br>`startDate` (ISO 8601 datetime, required) - Range start (generated: 30 days ago).<br>`endDate` (ISO 8601 datetime, required) - Range end (generated: now). |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Trends over time |

Ride/revenue trend buckets for a date range.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Trends retrieved successfully",
  "data": [
    { "period": "2026-12-01", "revenue": 120.5, "rides": 9 },
    { "period": "2026-12-02", "revenue": 98.25, "rides": 7 }
  ]
}
```

`data` is an **array** (not an object), sorted by `period` ascending. Each item is `{ period, revenue, rides }`: `revenue` is the sum of `finalFare` and `rides` the number of **completed** rides created in that bucket (a bucket with no completed rides is not listed). `period` depends on `interval`: `yyyy-MM-dd` for `DAILY`, the start of the week (a Sunday, `yyyy-MM-dd`) for `WEEKLY`, and `yyyy-MM` for `MONTHLY`. Rides are filtered by their creation date within `startDate` and `endDate`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Missing or invalid `interval` / dates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Export a CSV report

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/export` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `reportType` (REVENUE \| RIDES \| DRIVERS, required) - Which report. |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Export a CSV report |

Downloads a CSV (`Content-Type: text/csv`, `Content-Disposition: attachment`). The body is **not** the JSON envelope: do not call `response.json()` on it in the frontend; treat it as a file/blob.

**Success response** - `200`

The body is **CSV text** with headers `Content-Type: text/csv` and `Content-Disposition: attachment`, not the JSON envelope.

The file name is `report-<type>.csv` (`report-revenue.csv`, `report-rides.csv` or `report-drivers.csv`). The first line is the header.

| `reportType` | Columns | Rows |
|---|---|---|
| `REVENUE` or `RIDES` (identical output) | `Ride ID`, `Date`, `Status`, `Distance (km)`, `Final Fare (USD)` | Completed rides only, newest first. `Date` is the creation time in ISO 8601. |
| `DRIVERS` | `Driver ID`, `Name`, `Email`, `KYC Status`, `Total Rides`, `Avg Rating` | Every driver profile, newest first. A driver without a name shows `Unknown` and without an e-mail `N/A`. |

Values are written as they are, without quotes: a name or e-mail that contains a comma or a line break will break the columns of that row.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Missing / invalid `reportType`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Financial ledger summary

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/finances/ledger` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | `startDate` (ISO 8601 datetime, optional) - Range start.<br>`endDate` (ISO 8601 datetime, optional) - Range end. |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Financial ledger summary |

Totals over completed rides (optionally limited to a date range - enable the query parameters).

`platformCommission` is the sum, over the completed rides in range, of each ride's `finalFare` times the `adminFeePercentage` of that ride's vehicle type (see *List pricing rules*; 20% for a type without a rule), and `driverEarnings` is `totalRevenue` minus that commission. This differs from the dashboard's `platformCommission`, which is a fixed 20% of all revenue.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Financial ledger retrieved successfully",
  "data": {
    "totalRevenue": 1250.4,
    "platformCommission": 187.56,
    "driverEarnings": 1062.84,
    "totalCompletedRides": 143
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid date. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### List pricing rules

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/pricing` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › List pricing rules |

The fare rules per vehicle type.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pricing rules retrieved successfully",
  "data": [
    {
      "id": "<uuid>",
      "vehicleType": "Sedan",
      "baseFare": 2.5,
      "perKmRate": 0.7,
      "perMinRate": 0.15,
      "surgeMultiplier": 1,
      "adminFeePercentage": 20,
      "updatedAt": "2026-12-01T00:00:00.000Z"
    }
  ]
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Update a pricing rule

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/pricing/:vehicleType` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Update a pricing rule |

Changes the fare rule of one vehicle type (`vehicleType`, set to `Sedan` in the environment). Affects every new estimate - **use a local database only**.

**Request body**

```json
{
  "baseFare": 2.5,
  "perKmRate": 0.7,
  "perMinRate": 0.15,
  "surgeMultiplier": 1,
  "adminFeePercentage": 15
}
```

- All fields optional. `surgeMultiplier` 1-10, `adminFeePercentage` 0-100, others >= 0.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pricing rule updated successfully",
  "data": {
    "id": "<uuid>",
    "vehicleType": "Sedan",
    "baseFare": 2.5,
    "perKmRate": 0.7,
    "perMinRate": 0.15,
    "surgeMultiplier": 1,
    "adminFeePercentage": 15,
    "updatedAt": "2026-12-03T10:00:00.000Z"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No pricing rule for that vehicle type. |
| 422 | `VALIDATION_ERROR` | Unknown vehicle type or value out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Permission boundaries: what an Admin may not do

The two requests below are negative checks (Postman folder *06 - Admin Panel › Permission boundaries (run as ADMIN)*). Run them signed in as an **ADMIN**. They are the only two actions the code reserves for a Super Admin.

### Admin cannot invite a Super Admin (expected 403)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/create` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` (the **action** is Super-Admin-only) |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Permission boundaries (run as ADMIN) › Admin cannot invite a Super Admin (expected 403) |

An ADMIN may invite `ADMIN`s only. With `role: SUPER_ADMIN` the backend refuses before it looks at the e-mail, so nothing is created. The positive case is *Invite a Super Admin* in [SUPER-ADMIN.md](SUPER-ADMIN.md).

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "firstName": "Rui",
  "lastName": "Almeida",
  "email": "new.admin@example.com",
  "role": "SUPER_ADMIN"
}
```

**Expected result** - `403 FORBIDDEN` (this request exists to show the failure; there is no success response). The message is `Only a SUPER_ADMIN can create another SUPER_ADMIN`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | This is the expected result of this request (signed in as an ADMIN). A SUPER_ADMIN is allowed to do this, so the request answers `201` and its Postman test fails by design. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Admin cannot change an administrator's status (expected 403)

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/:userId/status` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` (the **action** is Super-Admin-only) |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 06 - Admin Panel › Permission boundaries (run as ADMIN) › Admin cannot change an administrator's status (expected 403) |

Aimed at another **administrator** (`adminUserId`, saved by *Invite an administrator*). An ADMIN may change the status of Customers and Drivers but not of another administrator; the target is not changed. The positive case is *Change an administrator's status* in [SUPER-ADMIN.md](SUPER-ADMIN.md).

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "status": "SUSPENDED",
  "reason": "Permission boundary check"
}
```

**Expected result** - `403 FORBIDDEN` (this request exists to show the failure; there is no success response). The message is `Only a SUPER_ADMIN can change another administrator's account status.`.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | This is the expected result of this request (signed in as an ADMIN). A SUPER_ADMIN is allowed to do this, so the request answers `200` and its Postman test fails by design. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that an Admin can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
| List rides | `GET` | `/api/v1/rides` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-rides) |
| Get one ride | `GET` | `/api/v1/rides/:id` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-one-ride) |
| Reviews about me | `GET` | `/api/v1/reviews/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#reviews-about-me) |
| Add an emergency contact | `POST` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-an-emergency-contact) |
| List my emergency contacts | `GET` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-emergency-contacts) |
| Create a support ticket | `POST` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#create-a-support-ticket) |
| List support tickets | `GET` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-support-tickets) |
| Add a message to a ticket | `POST` | `/api/v1/support/tickets/:id/messages` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-a-message-to-a-ticket) |
| List my notifications | `GET` | `/api/v1/notifications` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-notifications) |
| Mark all notifications as read | `PATCH` | `/api/v1/notifications/read-all` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-all-notifications-as-read) |
| Mark one notification as read | `PATCH` | `/api/v1/notifications/:id/read` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-one-notification-as-read) |
| Upload a single file | `POST` | `/api/v1/upload` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-a-single-file) |
| Upload several files | `POST` | `/api/v1/upload/multiple` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-several-files) |
| Login - Driver / Operator / Fleet Manager / Admin | `POST` | `/api/v1/auth/login` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#login---driver--operator--fleet-manager--admin) |
| Forgot password - request reset code | `POST` | `/api/v1/auth/forgot-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#forgot-password---request-reset-code) |
| Reset password - set a new password with the code | `POST` | `/api/v1/auth/reset-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#reset-password---set-a-new-password-with-the-code) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflows

**Approving a new Driver.** `GET /kyc/pending?role=DRIVER` (queue, paginated by `meta`) -> open the driver's documents with `GET /kyc/documents/pending` -> `PATCH /kyc/:id/accept-user` (activate) or `PATCH /kyc/:id/reject-user` with a reason. Document-level and profile-level decisions also exist (`/kyc/documents/:id/review`, `/kyc/profiles/:driverProfileId/review`). **Which id goes where:** `/kyc/:id/*-user` takes the **user** id (`items[].id` of `/kyc/pending`); `/kyc/documents/:id/review` takes the **document set** id; `/kyc/profiles/:driverProfileId/review` takes the **driver profile** id.

**Approving an Operator.** The same queue with `role=TVDE_OPERATOR`, then `accept-user` / `reject-user`.

**Vehicles.** `GET /vehicles?status=PENDING_REVIEW` -> `PATCH /vehicles/:id/review`. A reason (`adminNote`) is required to reject or suspend.

**Users.** `GET /users?role=&status=&page=&limit=` -> `PATCH /users/:userId/status`. Suspending ends the user's access immediately (their next call returns `401`) and takes a driver offline. Only a suspended/deactivated account can be set back to `ACTIVE` here.

**Promotions.** Create (`POST /promotions`), list, then switch on/off (`PATCH /promotions/:id`); codes cannot be edited after creation.

**Support and safety.** List all tickets with `GET /support/tickets`, reply with `POST /support/tickets/:id/messages`, set status/priority with `PATCH /support/admin/tickets/:id`. A reply by an admin to a ticket that has no admin yet makes that admin the ticket's admin (`adminId` is set), and any message on an `OPEN` ticket moves it to `IN_PROGRESS`; `PATCH /support/admin/tickets/:id` also sets you as the admin when the ticket has none. SOS: `GET /safety/sos/active`, then `PATCH /safety/sos/:id/resolve` (`RESOLVED` or `FALSE_ALARM`). Live alerts also arrive on Socket.IO.

**Analytics.** `GET /analytics/dashboard`, `/analytics/trends`, `/finances/ledger`; `GET /analytics/export` returns a **CSV file**, not JSON (download it as a blob).

**Pricing.** `GET /pricing`, then `PATCH /pricing/:vehicleType` (affects every new estimate immediately).

## E. Permission restrictions

- Admin routes require `ADMIN` or `SUPER_ADMIN`; every other role gets `403`.
- **Admin vs Super Admin** (the only differences found in the code):
  1. Only a Super Admin can invite another **Super Admin** (`POST /auth/admin/create` with `role: SUPER_ADMIN`).
  2. Only a Super Admin can change the status of **another administrator** (`PATCH /users/:userId/status`); an Admin gets `403`.
  3. The last active Super Admin can never be suspended or deactivated, and nobody can change their own status.
- `GET /users` without a `role` filter lists **every role**, including Operators, Fleet Managers and administrators (with each user's `fcmToken`). The `role` filter itself accepts only `CUSTOMER` and `DRIVER`, so administrators and Operators can be found only in the unfiltered list.
- The `accessLabel` of an admin profile (`SUPPORT` / `REGIONAL`) exists in the data but **no route enforces it**: every Admin can call every Admin API.
- Both Super-Admin-only actions have a negative check in Postman (*Permission boundaries (run as ADMIN)*, documented above).
- Approving an account is a KYC/onboarding decision; the status endpoint cannot approve a pending account.

## F. Frontend developer notes

- **Headers:** `Authorization`; `X-Auth-Portal: admin` on password routes.
- **Pagination:** `meta` for users, rides, promotions, tickets, KYC queue; none for vehicles and KYC document lists (filter client-side or by `status`).
- **Dates** in filters are ISO 8601 (`2026-12-01T00:00:00Z`).
- **Destructive/notifying actions:** broadcast, test SMS, status changes and pricing changes affect real users: add a confirmation dialog.
- **Common mistakes:** passing a user id where a document-set id is expected; using `/users` to find Operators; expecting JSON from `/analytics/export`; expecting a `SUPPORT`-label admin to be restricted.
