# TVDE Operator Panel: Authentication

For the Operator panel developer. All paths start with `/api/v1`. Shared headers, cookies and error
rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

This portal serves two roles:

- `TVDE_OPERATOR` — the licensed business owner. Signs up with email + password and completes
  onboarding.
- `FLEET_MANAGER` — a person invited by an Operator. There is no self-service sign-up: the account
  is created when the invitation is accepted (`POST /api/v1/fleet-manager-invitations/accept`) and can
  only sign in while it has an `ACTIVE` membership. One person may be a Fleet Manager of several
  Operators and then sends `X-Operator-Id` on Operator requests
  ([Fleet Manager guide](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md)).
  Right after sign-in, call
  [`GET /api/v1/fleet-manager/memberships`](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#listing-your-operators)
  to get the `operatorId` values.

Both roles use the same refresh cookie, `rt_operator`, and the same portal value, `operator`.

## 1. Operator sign-up

```text
POST /auth/operator/signup
        -> email with 6-digit code
        -> POST /auth/operator/verify-otp
        -> optional POST /auth/operator/resend-otp
```

### 1.1 `POST /api/v1/auth/operator/signup`

```json
{
  "email": "ops@example.com",
  "password": "Str0ng!pass",
  "referralCode": "DLABC234"
}
```

`referralCode` is optional (a generated or a custom code; see [16 — Referrals and wallet](../16-referrals-and-wallet/README.md#5-referral-codes)). Password rules are the same as every password account: 8–72 characters,
uppercase, lowercase, number and special character.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
    "channel": "EMAIL",
    "maskedTarget": "o***s@example.com",
    "expiresIn": 300
  }
}
```

The sign-up session lasts 15 minutes. The code lasts 5 minutes.

### 1.2 `POST /api/v1/auth/operator/verify-otp`

```json
{
  "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
  "email": "ops@example.com",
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
      "email": "ops@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "TVDE_OPERATOR",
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

The API also creates a `TvdeOperator` profile with `status: "DRAFT"` and a wallet. The Operator can
complete onboarding while the account is `PENDING_VERIFICATION`.

`POST /api/v1/auth/verify-otp` also works and adds `data.isNewUser: true`.

### 1.3 `POST /api/v1/auth/operator/resend-otp`

```json
{ "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d" }
```

The same email may be sent; it must match. The session id does not change. The old code stops
working. 60-second cooldown, maximum 3 resends.

## 2. Operator sign-in

### 2.1 `POST /api/v1/auth/operator/login`

```json
{
  "email": "ops@example.com",
  "password": "Str0ng!pass",
  "rememberMe": true
}
```

`200` returns `data.user` and `data.tokens`, exactly like Driver login. Native apps need
`X-Client-Platform: mobile` for the refresh token in JSON.

### 2.2 Shared login

`POST /api/v1/auth/login` with `X-Auth-Portal: operator` has the same body and response. It accepts
`TVDE_OPERATOR` and `FLEET_MANAGER`; the database role decides which one signs in.

## 3. Fleet Manager sign-in

### `POST /api/v1/auth/fleet-manager/login`

```json
{
  "email": "fleet.manager@deligo.test",
  "password": "Fleet@123",
  "rememberMe": true
}
```

This route accepts `FLEET_MANAGER` and, for backward compatibility, `TVDE_OPERATOR`. An Operator
signing in here receives the deprecation headers and should use `/auth/operator/login` instead.

A Fleet Manager needs:

1. role `FLEET_MANAGER`;
2. an `ACTIVE` `OperatorMember` membership;
3. no suspension/deletion.

Otherwise sign-in is `403 FORBIDDEN`:
`This account is not authorized to sign in to this app.`

A Fleet Manager's access is decided by the Operator's granted permissions on every request. A role
alone is not enough. Permission names are listed in the
[association guide](../02-registration-and-approval/tvde-operator-panel-signup-and-onboarding.md#12-fleet-managers).

## 4. Forgot and reset password

| Step | Operator-specific | Fleet Manager-specific | Shared |
|---|---|---|---|
| Request | `POST /api/v1/auth/operator/forget-password` | `POST /api/v1/auth/fleet-manager/forget-password` | `POST /api/v1/auth/forgot-password` + `X-Auth-Portal: operator` |
| Reset | `POST /api/v1/auth/operator/reset-password` | `POST /api/v1/auth/fleet-manager/reset-password` | `POST /api/v1/auth/reset-password` + `X-Auth-Portal: operator` |

The shared `operator` portal accepts both `OPERATOR` and `FLEET_MANAGER` recovery scopes. The
role-specific routes accept only their own scope. Finish the reset through the same family that
started it.

Request body:

```json
{ "email": "ops@example.com" }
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
      "maskedTarget": "o***s@example.com",
      "expiresIn": 300,
      "maxAttempts": 5,
      "message": "If an account exists with this email, an OTP has been sent. Please check your email."
    }
  }
}
```

Reset body:

```json
{
  "resetSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
  "otp": "482913",
  "password": "NewStr0ng!pass"
}
```

`200` returns `Password reset successfully` and
`data.message: "Password reset successfully. You can now log in."` All sessions are revoked.

## 5. Change password

`POST /api/v1/auth/change-password` with an Operator or Fleet Manager Bearer token:

```json
{
  "currentPassword": "Str0ng!pass",
  "newPassword": "NewStr0ng!pass"
}
```

Every session is revoked. The response is the same as for a Driver.

## 6. Deprecated Operator aliases

These still work and forward to the Operator implementation:

| Deprecated | Use |
|---|---|
| `POST /api/v1/auth/fleet-manager/signup` | `POST /api/v1/auth/operator/signup` |
| `POST /api/v1/auth/fleet-manager/resend-otp` | `POST /api/v1/auth/operator/resend-otp` |
| `POST /api/v1/auth/fleet-manager/verify-otp` | `POST /api/v1/auth/operator/verify-otp` |
| `POST /api/v1/auth/fleet-manager/login` | Still needed for Fleet Managers; Operators should use `/auth/operator/login` |
| `POST /api/v1/auth/operator/forget-password` | Preferred for Operators |
| `POST /api/v1/auth/operator/reset-password` | Preferred for Operators |

Do not build a new "Fleet Manager sign-up" screen. The legacy route creates a `TVDE_OPERATOR`, not a
Fleet Manager.

## 7. Errors

| Status | `code` / message | When | What to do |
|---|---|---|---|
| `409` | `CONFLICT` email exists | Sign-up with registered email | Offer sign-in |
| `400` | `BAD_REQUEST` | Wrong/expired code, bad referral, bad reset session | Show message; restart if needed |
| `400` | `OTP_FLOW_MISMATCH` | Code from another flow | Use the Operator sign-up session |
| `404` | `NOT_FOUND` | Sign-up session expired | Restart sign-up |
| `401` | `UNAUTHORIZED` `Invalid credentials` | Wrong email/password | Show sign-in error |
| `403` | `FORBIDDEN` | Not an Operator/Fleet Manager; suspended/deactivated; membership not active | Show message; do not retry |
| `429` | `RATE_LIMIT_EXCEEDED` | Cooldown/quota/attempts | Wait |
| `502` | `OTP_EMAIL_DELIVERY_FAILED` | Code not sent | Retry later |

An Operator that has submitted onboarding but is not yet approved can sign in and track status. A
rejected Operator can sign in and edit. A suspended or deactivated Operator cannot sign in.
