# Password Recovery and Change

For Driver, Operator, Fleet Manager and Admin portals. Customers have no password. All paths start
with `/api/v1`. Shared errors and rate limits are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Route families

Use **one family** for a reset. A reset session started through the shared route can only be
finished through the shared route; a role-specific session can only be finished through that role's
route.

| Portal | Request code | Reset | Required header |
|---|---|---|---|
| Driver | `POST /api/v1/auth/driver/forget-password` | `POST /api/v1/auth/driver/reset-password` | none |
| Operator | `POST /api/v1/auth/operator/forget-password` | `POST /api/v1/auth/operator/reset-password` | none |
| Fleet Manager | `POST /api/v1/auth/fleet-manager/forget-password` | `POST /api/v1/auth/fleet-manager/reset-password` | none |
| Admin | `POST /api/v1/auth/admin/forget-password` | `POST /api/v1/auth/admin/reset-password` | none |
| Shared | `POST /api/v1/auth/forgot-password` | `POST /api/v1/auth/reset-password` | `X-Auth-Portal: driver \| operator \| admin` |

The shared `operator` portal accepts both Operator and Fleet Manager accounts.

## 2. Request a reset code

```json
{ "email": "user@example.com" }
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
      "maskedTarget": "u***r@example.com",
      "expiresIn": 300,
      "maxAttempts": 5,
      "message": "If an account exists with this email, an OTP has been sent. Please check your email."
    }
  }
}
```

Rules:

- The answer is identical whether or not an account exists.
- A code is sent only for an existing account of the portal's role scope, in good standing, with a
  password.
- Customers, unknown addresses, suspended/deactivated accounts and social-only accounts get the same
  answer and no email.
- A new request retires the previous reset code for that account.
- The code is 6 digits and lasts 5 minutes.
- There are at most 5 wrong tries.
- Email delivery failure is logged and not exposed; the caller can retry after the cooldown.

Do not use the response to decide whether the email exists. Always show the generic message.

## 3. Reset the password

```json
{
  "resetSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
  "otp": "482913",
  "password": "NewStr0ng!pass"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password reset successfully",
  "data": {
    "message": "Password reset successfully. You can now log in."
  }
}
```

The password must satisfy the normal complexity rules. On success:

- the credentials password is replaced;
- every session and access token is revoked;
- the reset session is consumed.

The user must sign in again on every device.

## 4. Change password while signed in

### `POST /api/v1/auth/change-password`

Requires a Bearer token.

```json
{
  "currentPassword": "Str0ng!pass",
  "newPassword": "NewStr0ng!pass"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password changed successfully",
  "data": {
    "message": "Password changed. Please sign in again on every device."
  }
}
```

Rules:

- The current password is required.
- The new password must differ from the current one.
- A passwordless account gets `400 NO_PASSWORD`.
- A wrong current password gets `401 UNAUTHORIZED`.
- Every session is revoked, including the current one.
- The refresh cookie is cleared.

## 5. Password rules

| Rule | Value |
|---|---|
| Length | 8–72 characters |
| Uppercase | At least one |
| Lowercase | At least one |
| Number | At least one |
| Special character | At least one |
| Bcrypt limit | 72 bytes; longer passwords are refused rather than silently truncated |

## 6. Errors

| Status | `code` / message | Cause | What to do |
|---|---|---|---|
| `400` | `BAD_REQUEST` `Invalid or expired password reset session` | Unknown, used or wrong-family session | Request a new code |
| `400` | `BAD_REQUEST` `Password reset account is no longer available` | Account changed role/status or lost its password | Request a new code or contact support |
| `400` | `NO_PASSWORD` | Passwordless account | Use the correct sign-in method |
| `400` | `The new password must be different from the current one` | Change-password | Choose a new password |
| `401` | `UNAUTHORIZED` `Current password is incorrect` | Change-password | Re-enter current password |
| `401` | `UNAUTHORIZED` | Access token missing/expired | Refresh or sign in |
| `422` | `VALIDATION_ERROR` | Weak password, bad `resetSessionId`, missing field | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many wrong codes or requests | Wait; restart if the session ended |
| `429` | `Too many invalid attempts. Password reset session terminated.` | 5 wrong reset codes | Request a new code |

## 7. UX notes

- Disable the submit button while a request is in flight; double-submits can consume a one-time code.
- Show the masked target from `data.result.maskedTarget`, not the address the user typed.
- Do not auto-retry reset requests.
- After a successful reset, clear local tokens and go to the sign-in screen.
- After change-password, clear local tokens and go to the sign-in screen.
