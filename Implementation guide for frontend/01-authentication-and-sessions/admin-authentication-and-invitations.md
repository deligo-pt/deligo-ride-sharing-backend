# Admin and Super Admin: Authentication and Invitations

For the Admin panel developer. All paths start with `/api/v1`. Shared headers, cookies and error
rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

`ADMIN` and `SUPER_ADMIN` both use the Admin portal and the `rt_admin` refresh cookie. `SUPER_ADMIN`
satisfies every `ADMIN` route. Only a `SUPER_ADMIN` can invite another `SUPER_ADMIN` or change
another administrator's account status.

## 1. Sign in

### `POST /api/v1/auth/admin/login`

```json
{
  "email": "superadmin@deligo.test",
  "password": "SuperAdmin@123",
  "rememberMe": false
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully",
  "data": {
    "user": {
      "id": "976f6d81-8081-4fb1-8af0-64b31a342400",
      "email": "superadmin@deligo.test",
      "phone": null,
      "firstName": "Super",
      "lastName": "Admin",
      "role": "SUPER_ADMIN",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "DLBY2A34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-11-29T09:12:55.601Z"
    },
    "tokens": {
      "accessToken": "<accessToken>",
      "refreshToken": "<refreshToken>",
      "expiresIn": 900
    }
  }
}
```

Web clients get only the access token in JSON; the refresh token is the `rt_admin` cookie. Native
clients send `X-Client-Platform: mobile`.

The shared login is equivalent:

```http
POST /api/v1/auth/login
X-Auth-Portal: admin
```

## 2. Invite an administrator

There is no Admin sign-up. An existing Admin or Super Admin creates an invitation.

### `POST /api/v1/auth/admin/create`

Requires `Authorization: Bearer <accessToken>` for `ADMIN` or `SUPER_ADMIN`.

```json
{
  "firstName": "Maria",
  "lastName": "Costa",
  "email": "maria@example.com",
  "role": "ADMIN"
}
```

`role` is `ADMIN` (default) or `SUPER_ADMIN`.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Admin invitation sent successfully",
  "data": {
    "user": {
      "id": "976f6d81-8081-4fb1-8af0-64b31a342400",
      "email": "maria@example.com",
      "phone": null,
      "firstName": "Maria",
      "lastName": "Costa",
      "role": "ADMIN",
      "status": "PENDING_VERIFICATION",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "DLBY2A34",
      "isEmailVerified": false,
      "isPhoneVerified": false,
      "createdAt": "2026-11-29T09:12:55.601Z"
    },
    "message": "Admin created. Invitation link sent to email."
  }
}
```

The invitation email links to:

```text
<ADMIN_FRONTEND_URL>/set-password?token=<one-time-token>
```

The token lasts 24 hours and works once.

Rules and errors:

| Status | `code` | Cause |
|---|---|---|
| `403` | `FORBIDDEN` | An `ADMIN` tried to invite a `SUPER_ADMIN` |
| `409` | `CONFLICT` | Email already belongs to an account |
| `500` | `EMAIL_DELIVERY_FAILED` | The invitation email could not be delivered |
| `422` | `VALIDATION_ERROR` | Missing name/email, invalid email, invalid role |

An `ADMIN` can invite another `ADMIN`. A `SUPER_ADMIN` can invite either role.

## 3. Set the password from the invitation

### `POST /api/v1/auth/admin/set-password`

Public. The panel's `/set-password` page reads `token` from the query string and sends it here.

```json
{
  "token": "<one-time-token-from-email>",
  "password": "Str0ng!pass"
}
```

`200`:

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

The account becomes `ACTIVE`, the email is marked verified, and a credentials account is created or
updated. All existing sessions for that user are revoked.

Errors:

| Status | `code` / message | Cause |
|---|---|---|
| `400` | `Invalid or expired invitation link` | Unknown, used or expired token |
| `400` | `Admin user account not found or has been deleted` | Account removed |
| `400` | `Invalid or expired invitation link` | Account is no longer `PENDING_VERIFICATION` or is not an Admin |
| `422` | `VALIDATION_ERROR` | Weak password or missing token |

An invitation can only activate an account that is still waiting for it. It must never lift a later
suspension or deactivation.

## 4. Resend an invitation

### `POST /api/v1/auth/admin/resend-invite`

Public.

```json
{ "email": "maria@example.com" }
```

`200` always returns the same generic body:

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

The same answer is returned for an unknown address, a non-admin account, an already active admin and
a pending admin. Only the last one receives email. There is a 60-second cooldown and the same hourly
quota as other code sends.

## 5. Forgot and reset password

| Step | Admin-specific | Shared |
|---|---|---|
| Request | `POST /api/v1/auth/admin/forget-password` | `POST /api/v1/auth/forgot-password` + `X-Auth-Portal: admin` |
| Reset | `POST /api/v1/auth/admin/reset-password` | `POST /api/v1/auth/reset-password` + `X-Auth-Portal: admin` |

Request:

```json
{ "email": "maria@example.com" }
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password reset code sent successfully",
  "data": {
    "result": {
      "resetSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
      "channel": "EMAIL",
      "maskedTarget": "m***a@example.com",
      "expiresIn": 300,
      "maxAttempts": 5,
      "message": "If an account exists with this email, an OTP has been sent. Please check your email."
    }
  }
}
```

Reset:

```json
{
  "resetSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
  "otp": "482913",
  "password": "NewStr0ng!pass"
}
```

`200` and all sessions revoked. The shared admin portal accepts `ADMIN` and `SUPER_ADMIN` recovery
scopes.

## 6. Change password

`POST /api/v1/auth/change-password` with an Admin Bearer token:

```json
{
  "currentPassword": "SuperAdmin@123",
  "newPassword": "NewSuperAdmin@123"
}
```

Every session, including this one, is revoked. The response is the standard change-password body.

## 7. Session and security notes

- The Admin panel should treat `403` as final: wrong role, suspended account, or a Super Admin
  restriction. Do not refresh in a loop.
- If an Admin changes their own password, send them to sign-in again.
- If a Super Admin changes another administrator's status, that administrator's sessions are
  revoked immediately.
- An Admin invitation is not a session. The invitee cannot call protected routes until
  `set-password` succeeds and they sign in.
