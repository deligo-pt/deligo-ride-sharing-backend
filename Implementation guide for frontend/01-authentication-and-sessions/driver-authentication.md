# Driver App: Authentication

For the Driver app developer. All paths start with `/api/v1`. Shared headers, cookies and error rules
are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

The Driver signs up with an email and password, confirms the email with a 6-digit code, then
continues onboarding while the account is `PENDING_VERIFICATION`. That status is allowed to hold a
session and to call the Driver registration/document endpoints. It is not enough to go online.

## 1. Sign-up and email verification

```text
POST /auth/driver/signup
        -> email with 6-digit code
        -> POST /auth/driver/verify-otp
        -> optional POST /auth/driver/resend-otp
```

### 1.1 `POST /api/v1/auth/driver/signup`

```json
{
  "email": "ana@example.com",
  "password": "Str0ng!pass",
  "referralCode": "DLABC234"
}
```

`referralCode` is optional (a generated or a custom code; see [16 — Referrals and wallet](../16-referrals-and-wallet/README.md#5-referral-codes)). The password must be 8–72 characters with an uppercase letter, a
lowercase letter, a number and a special character.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
    "channel": "EMAIL",
    "maskedTarget": "a***a@example.com",
    "expiresIn": 300
  }
}
```

The sign-up session lasts 15 minutes. A code is 6 digits and lasts 5 minutes.

### 1.2 `POST /api/v1/auth/driver/verify-otp`

```json
{
  "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
  "email": "ana@example.com",
  "otp": "482913"
}
```

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Account verified and created successfully",
  "data": {
    "user": {
      "id": "976f6d81-8081-4fb1-8af0-64b31a342400",
      "email": "ana@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "DRIVER",
      "status": "PENDING_VERIFICATION",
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

At the same time the API creates a Driver profile with `kycStatus: "NOT_SUBMITTED"` and
`isAvailable: false`, and a wallet.

`POST /api/v1/auth/verify-otp` also works for this code. It adds `data.isNewUser: true`.

### 1.3 `POST /api/v1/auth/driver/resend-otp`

```json
{ "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d" }
```

You may also send the same `email`; it must match the session. The `authSessionId` does not change.
The previous code stops working. Disable resend for 60 seconds. At most 3 resends per session.

## 2. Sign-in

### 2.1 `POST /api/v1/auth/driver/login`

```json
{
  "email": "ana@example.com",
  "password": "Str0ng!pass",
  "rememberMe": true
}
```

`rememberMe` defaults to `false`: 1-day refresh session. `true` gives 30 days.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully",
  "data": {
    "user": {
      "id": "976f6d81-8081-4fb1-8af0-64b31a342400",
      "email": "ana@example.com",
      "phone": null,
      "firstName": "Ana",
      "lastName": "Silva",
      "role": "DRIVER",
      "status": "PENDING_VERIFICATION",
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

Native apps must send `X-Client-Platform: mobile` to receive `data.tokens.refreshToken`. Web clients
receive only the access token in JSON; the refresh token is the `rt_driver` cookie.

### 2.2 Shared login

`POST /api/v1/auth/login` with `X-Auth-Portal: driver` has the same body and response. Use one login
entry point consistently; do not call both.

## 3. Forgot and reset password

There are two equivalent route families. Use the portal-specific one or the shared one, but finish
the reset in the same family that started it.

| Step | Driver-specific | Shared |
|---|---|---|
| Request code | `POST /api/v1/auth/driver/forget-password` | `POST /api/v1/auth/forgot-password` + `X-Auth-Portal: driver` |
| Reset | `POST /api/v1/auth/driver/reset-password` | `POST /api/v1/auth/reset-password` + `X-Auth-Portal: driver` |

### Request code

```json
{ "email": "ana@example.com" }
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
      "maskedTarget": "a***a@example.com",
      "expiresIn": 300,
      "maxAttempts": 5,
      "message": "If an account exists with this email, an OTP has been sent. Please check your email."
    }
  }
}
```

The answer is identical whether or not the account exists. The code is sent in the background.
A new request retires the previous reset code for that account.

### Reset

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

Every session is revoked after a successful reset. The Driver must sign in again everywhere.

## 4. Change password

`POST /api/v1/auth/change-password` with a Bearer token.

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

Every session, including this one, is revoked. The new password must differ from the current one.
A passwordless account receives `400 NO_PASSWORD`.

## 5. Errors

| Status | `code` / message | When | What to do |
|---|---|---|---|
| `409` | `CONFLICT` `A user with this email address already exists` | Sign-up with a registered email | Offer sign-in |
| `400` | `BAD_REQUEST` | Wrong code, expired code, bad referral, bad reset session | Show message; restart if expired |
| `400` | `OTP_FLOW_MISMATCH` | Code from another flow | Use the Driver sign-up session |
| `404` | `NOT_FOUND` `Signup session expired or not found...` | Sign-up session gone | Restart sign-up |
| `401` | `UNAUTHORIZED` `Invalid credentials` | Wrong email/password | Show sign-in error |
| `401` | `UNAUTHORIZED` `Current password is incorrect` | Change-password | Re-enter current password |
| `403` | `FORBIDDEN` | Not a Driver account; suspended/deactivated; no active Fleet Manager membership | Show message; do not retry blindly |
| `404` | `NOT_FOUND` | Session id not yours; reset session missing | Refresh the list or restart |
| `429` | `RATE_LIMIT_EXCEEDED` | Cooldown, quota, too many tries | Wait; use `Retry-After` when present |
| `502` | `OTP_EMAIL_DELIVERY_FAILED` | Code could not be sent | Retry later |

A Driver in `PENDING_VERIFICATION` can sign in and continue onboarding. A Driver in `SUSPENDED` or
`DEACTIVATED` cannot. A Driver whose KYC is rejected is sent back to `PENDING_VERIFICATION` and all
sessions are ended; sign in again after correcting the documents.
