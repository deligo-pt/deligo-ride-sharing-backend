# Admin and Super Admin: Authentication and Invitations

For the Admin panel developer. All paths start with `/api/v1`. Shared headers, cookies and error
rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

`ADMIN` and `SUPER_ADMIN` both use the Admin portal and the `rt_admin` refresh cookie. Three rules
apply to every screen of the panel:

- **Signing in takes two steps.** A correct password alone never returns tokens; a code from an
  authenticator app is required (section 1).
- **The `ADMIN` role alone grants nothing.** Each Admin route needs a specific `admin:*` permission
  (section 2). `SUPER_ADMIN` passes every permission check.
- **Sensitive actions need a fresh code** (step-up, section 3), also for a `SUPER_ADMIN`.

## 1. Sign in

### Step 1: `POST /api/v1/auth/admin/login`

```json
{
  "email": "superadmin@deligo.test",
  "password": "SuperAdmin@123"
}
```

The shared login is equivalent:

```http
POST /api/v1/auth/login
X-Auth-Portal: admin
```

A correct password returns **no tokens and sets no cookie**. The `200` body says which step is next.

The administrator already has an authenticator (`message`: `Enter the code from your authenticator
app`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Enter the code from your authenticator app",
  "data": {
    "mfaRequired": true,
    "mfaChallengeToken": "<challengeToken>",
    "methods": ["TOTP"]
  }
}
```

First sign-in, no authenticator yet (`message`: `Set up an authenticator app to finish signing in`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Set up an authenticator app to finish signing in",
  "data": {
    "mfaRequired": true,
    "mfaEnrollmentToken": "<enrollmentToken>",
    "enrollmentRequired": true
  }
}
```

Branch on `data.enrollmentRequired`. The challenge token lasts 5 minutes, the enrolment token 10
minutes. Each token works once. Keep them in memory only. The enrolment token is accepted only by
`/security/mfa/setup` and `/security/mfa/verify`; sent as a Bearer token anywhere else it is rejected.

### Step 2a: `POST /api/v1/auth/login/mfa`

Public. Send the challenge token with either the 6-digit code **or** one recovery code, never both.

```json
{ "mfaChallengeToken": "<challengeToken>", "code": "482913" }
```

```json
{ "mfaChallengeToken": "<challengeToken>", "recoveryCode": "ABCD-EFGH-IJKL-MNOP" }
```

`200` `Logged in successfully`: `data.user` and `data.tokens`, the same shape as every other portal's
sign-in. Web clients get only the access token in JSON; the refresh token is the `rt_admin` cookie.
Native clients send `X-Client-Platform: mobile`; only then does `data.tokens` include `refreshToken`
(the example below shows the native response).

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

### Step 2b: first-time enrolment

1. `POST /api/v1/security/mfa/setup`

   ```json
   { "mfaEnrollmentToken": "<enrollmentToken>" }
   ```

   `200`: `data` is `{ "method": "TOTP", "secret": "...", "otpauthUrl": "otpauth://..." }`. Render
   `otpauthUrl` as a QR code and show `secret` for manual entry. Do not store either. Call `setup`
   **once** per screen: every call replaces the pending secret, so a repeated call (a retry, or a
   double render in development) makes the QR code the user already scanned stop working.

2. `POST /api/v1/security/mfa/verify`

   ```json
   { "mfaEnrollmentToken": "<enrollmentToken>", "code": "482913" }
   ```

   `200` `Authenticator set up. Store your recovery codes somewhere safe.`: `data` is
   `{ "recoveryCodes": ["..."], "user": {...}, "tokens": {...} }`. The administrator is now signed in,
with the same cookie and `refreshToken` rules as step 2a: the `rt_admin` cookie is set, and
`tokens.refreshToken` is included only for native clients.

The 10 recovery codes are shown **only this once**. Make the user save them before leaving the screen.
Each works once.

### Replacing an authenticator (already signed in)

Get a step-up token with scope `ACCOUNT_SECURITY_CHANGE` (section 3), then call
`POST /security/mfa/setup` with `Authorization` and `X-Step-Up-Token` and an empty JSON body `{}`, and
`POST /security/mfa/verify` with `Authorization` and `{ "code": "..." }`. The old authenticator keeps
working until the new one is verified. Verifying returns new recovery codes (no `user` or `tokens`)
and signs out every other session.

### Sign-in and MFA errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `AUTH_MFA_INVALID` | Wrong code, or a code or recovery code that was already used |
| `401` | `UNAUTHORIZED` | The challenge or enrolment token expired or was used, the password changed after step 1, or the account can no longer sign in: go back to step 1 |
| `409` | `AUTH_MFA_SETUP_NOT_STARTED` | `verify` was called before `setup` |
| `409` | `CONFLICT` | Two `setup` calls ran at once, or `verify` was sent for an enrolment that was already completed or restarted: call `setup` again and rescan |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many code attempts for this account (5 per 15 minutes), or the sign-in rate limit |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Replacing an authenticator without a valid step-up token |
| `422` | `VALIDATION_ERROR` | Code is not 6 digits, or both `code` and `recoveryCode` were sent |

The code-attempt limit is counted per account, not per token, and is shared by `/auth/login/mfa`,
`/security/mfa/verify` and `/auth/step-up`. Starting a new sign-in does not reset it; a correct code
does. While it is exceeded, show a "try again later" message instead of sending the user back to step 1.

### Admin session limits

An admin session ends after **15 minutes without a request** and **8 hours after sign-in**, however
often it is refreshed (server defaults). `rememberMe` is ignored for administrators. An ended session
answers `401`; if refresh also fails, send the user to step 1.

## 2. Permissions

Every Admin route names one or more `admin:*` codes. Without the code an `ADMIN` gets:

```json
{
  "success": false,
  "statusCode": 403,
  "message": "You do not have the permission required for this action.",
  "code": "RBAC_PERMISSION_DENIED"
}
```

The other admin guides list the code next to each endpoint. A newly invited `ADMIN` has **no**
permissions until a `SUPER_ADMIN` grants them.

| Method and path | Permission | Use |
|---|---|---|
| `GET /users/permissions/catalogue` | any `ADMIN` | All codes, with tier, step-up scopes and `superAdminOnly` |
| `GET /users/:userId/permissions` | `admin:permission:manage` or `admin:user:view` | `data`: `{ userId, permissionCodes }` |
| `PUT /users/:userId/permissions` | `admin:permission:manage` (`SUPER_ADMIN` only) + step-up `ADMIN_PERMISSION_CHANGE` | Replace the full set: `{ "permissionCodes": [...], "reason": "..." }` |

`PUT` answers `200` when applied, or `202` with `{ approvalId, status, expiresAt, payloadHash }` when a
high-risk code was added and a second `SUPER_ADMIN` must approve it at
`POST /admin/approvals/:approvalId/approve`. Codes marked `superAdminOnly` in the catalogue can never
be granted to an `ADMIN`.

Approvals, permission errors, settings and Customer administration are in
[Admin platform APIs](../admin-panel-platform-apis.md).

## 3. Step-up: `POST /api/v1/auth/step-up`

Some actions need proof that the administrator is present right now. Without it they answer
`403 AUTH_STEP_UP_REQUIRED`.

```http
POST /api/v1/auth/step-up
Authorization: Bearer <accessToken>
```

```json
{ "scope": "ACCOUNT_SECURITY_CHANGE", "code": "482913" }
```

`200` `Identity verified`: `data` is `{ "stepUpToken": "...", "expiresIn": 300 }`.

Send it on the protected request:

```http
X-Step-Up-Token: <stepUpToken>
```

- The token is bound to this user, this session and **one scope**, and lasts 5 minutes. It can be
  reused within that time. A token refresh creates a new session, so get a new token after it.
- `403 AUTH_STEP_UP_INVALID`: expired, wrong scope or wrong session. Ask for a code again.
- `code` is the authenticator code; a recovery code is not accepted here. A code cannot be used
  twice, so right after signing in wait for the next one.

The usual pattern: call the action; on `AUTH_STEP_UP_REQUIRED` or `AUTH_STEP_UP_INVALID`, open a code
dialog, call `/auth/step-up` with the scope for that action, and retry once.

| Scope | Actions in these guides |
|---|---|
| `ADMIN_PERMISSION_CHANGE` | Invite an administrator, read or change permissions, change an administrator's account status |
| `ACCOUNT_SECURITY_CHANGE` | Suspend or deactivate a Customer or Driver account; suspend, reactivate or deactivate an Operator; suspend or terminate an association; ride cancel, terminate, reassign and dispatch stop; replace your authenticator |
| `PRIVILEGED_ACCOUNT_DEACTIVATION` | Deactivate a Fleet Manager or administrator account (`PATCH /users/:userId/status`) |
| `SENSITIVE_PROFILE_UPDATE` | Driver registration completion; Operator approval, licence renewal review and licence expiry |
| `SENSITIVE_DATA_ACCESS` | Driver and vehicle document download links, unmasked Customer data, report export |
| `GLOBAL_PRICING_CONFIG_CHANGE` | Change pricing |

The account actions of user management and KYC review (`PATCH /users/:userId/status`,
`/kyc/:id/...`) pick their permission, and therefore the scope, from the target account. Handle
`AUTH_STEP_UP_REQUIRED` on them like on any other action.

## 4. Invite an administrator

There is no Admin sign-up. An existing Admin or Super Admin creates an invitation.

### `POST /api/v1/auth/admin/create`

Requires `admin:user:create-admin` and a step-up token with scope `ADMIN_PERMISSION_CHANGE`. That
permission is `superAdminOnly`, so **only a `SUPER_ADMIN` can invite administrators**.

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
| `403` | `RBAC_PERMISSION_DENIED` | The caller is an `ADMIN` |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Missing or wrong step-up token |
| `409` | `CONFLICT` | Email already belongs to an account |
| `500` | `EMAIL_DELIVERY_FAILED` | The invitation email could not be delivered |
| `422` | `VALIDATION_ERROR` | Missing name/email, invalid email, invalid role |

A `SUPER_ADMIN` can invite either role. The invited `ADMIN` then needs permissions (section 2).

## 5. Set the password from the invitation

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

## 6. Resend an invitation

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

## 7. Forgot and reset password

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

## 8. Change password

`POST /api/v1/auth/change-password` with an Admin Bearer token:

```json
{
  "currentPassword": "SuperAdmin@123",
  "newPassword": "NewSuperAdmin@123"
}
```

Every session, including this one, is revoked. The response is the standard change-password body.

## 9. Session and security notes

- `403` never means "refresh". `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` are solved by
  step-up (section 3). `RBAC_PERMISSION_DENIED` and other `403`s are final: hide or disable the
  action.
- If an Admin changes their own password, send them to sign-in again.
- If a Super Admin changes another administrator's status, that administrator's sessions are
  revoked immediately.
- An Admin invitation is not a session. The invitee cannot call protected routes until
  `set-password` succeeds, they sign in and they enrol an authenticator.
