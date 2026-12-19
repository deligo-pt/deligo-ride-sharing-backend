# 01 — Authentication and Sessions

This folder covers every way a user gets a session, keeps it alive, recovers a password, or ends it.
Shared header, cookie, envelope and error rules live in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer authentication](customer-authentication.md) | Customer app: email/phone OTP and Google, Facebook, Apple |
| [Driver authentication](driver-authentication.md) | Driver app: sign-up, OTP verification, login and recovery |
| [Operator and Fleet Manager authentication](operator-and-fleet-manager-authentication.md) | Operator panel: Operator sign-up/login and Fleet Manager login |
| [Admin authentication and invitations](admin-authentication-and-invitations.md) | Admin panel: login, invite, resend invite, set-password |
| [Token refresh, logout and sessions](token-refresh-logout-and-sessions.md) | All portals: refresh rotation, logout, logout-all, session list/revoke |
| [Password recovery and change](password-recovery-and-change.md) | All password accounts: forgot/reset and change-password |
| [Auth error reference](auth-error-reference.md) | Every auth error code and the correct frontend reaction |

## 2. Endpoint map

### Customer and social

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/auth/customer/request-otp` | Public |
| POST | `/api/v1/auth/customer/verify-otp` | Public |
| POST | `/api/v1/auth/customer/resend-otp` | Public |
| POST | `/api/v1/auth/google` | Public |
| POST | `/api/v1/auth/facebook` | Public |
| POST | `/api/v1/auth/apple` | Public |

### Shared

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/auth/login` | Public + `X-Auth-Portal` |
| POST | `/api/v1/auth/verify-otp` | Public |
| POST | `/api/v1/auth/forgot-password` | Public + `X-Auth-Portal` |
| POST | `/api/v1/auth/reset-password` | Public + `X-Auth-Portal` |
| POST | `/api/v1/auth/refresh` | Public |
| POST | `/api/v1/auth/refresh-token` | Alias of `/api/v1/auth/refresh` |
| POST | `/api/v1/auth/logout` | Optional Bearer |
| GET | `/api/v1/auth/sessions` | Any signed-in role |
| DELETE | `/api/v1/auth/sessions/:sessionId` | Any signed-in role |
| POST | `/api/v1/auth/logout-all` | Any signed-in role |
| POST | `/api/v1/auth/change-password` | Any signed-in role with a password |

### Driver

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/auth/driver/signup` | Public |
| POST | `/api/v1/auth/driver/resend-otp` | Public |
| POST | `/api/v1/auth/driver/verify-otp` | Public |
| POST | `/api/v1/auth/driver/login` | Public |
| POST | `/api/v1/auth/driver/forget-password` | Public |
| POST | `/api/v1/auth/driver/reset-password` | Public |

### Operator and Fleet Manager

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/auth/operator/signup` | Public |
| POST | `/api/v1/auth/operator/resend-otp` | Public |
| POST | `/api/v1/auth/operator/verify-otp` | Public |
| POST | `/api/v1/auth/operator/login` | Public |
| POST | `/api/v1/auth/operator/forget-password` | Public |
| POST | `/api/v1/auth/operator/reset-password` | Public |
| POST | `/api/v1/auth/fleet-manager/login` | Public |

### Admin

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/auth/admin/login` | Public. Returns an MFA step, not tokens |
| POST | `/api/v1/auth/login/mfa` | Public, with the challenge token |
| POST | `/api/v1/security/mfa/setup` | Enrolment token (first sign-in), or signed-in admin with step-up (replacing an authenticator) |
| POST | `/api/v1/security/mfa/verify` | Enrolment token, or signed-in admin (no step-up header) |
| POST | `/api/v1/auth/step-up` | `ADMIN` or `SUPER_ADMIN` |
| POST | `/api/v1/auth/admin/create` | `admin:user:create-admin` (`SUPER_ADMIN` only) + step-up |
| POST | `/api/v1/auth/admin/set-password` | Public |
| POST | `/api/v1/auth/admin/resend-invite` | Public |
| POST | `/api/v1/auth/admin/forget-password` | Public |
| POST | `/api/v1/auth/admin/reset-password` | Public |

### Deprecated aliases

| Method | Path | Replacement |
|---|---|---|
| POST | `/api/v1/auth/fleet-manager/signup` | `/api/v1/auth/operator/signup` |
| POST | `/api/v1/auth/fleet-manager/resend-otp` | `/api/v1/auth/operator/resend-otp` |
| POST | `/api/v1/auth/fleet-manager/verify-otp` | `/api/v1/auth/operator/verify-otp` |
| POST | `/api/v1/auth/fleet-manager/login` | `/api/v1/auth/operator/login` for Operators; still the Fleet Manager login |
| POST | `/api/v1/auth/fleet-manager/forget-password` | `/api/v1/auth/operator/forget-password` for Operators |
| POST | `/api/v1/auth/fleet-manager/reset-password` | `/api/v1/auth/operator/reset-password` for Operators |

## 3. Session model

```text
sign in / verify OTP        (Admin: password -> MFA code -> tokens)
  -> accessToken + refreshToken
  -> browser gets rt_<portal> HttpOnly cookie; native also gets refreshToken in data.tokens
  -> access token expires after 15 minutes
  -> POST /auth/refresh with the latest refresh token
  -> new access token + new refresh token + new session id
```

A user may have several sessions (devices). `GET /auth/sessions` lists them. Revoking one session
does not revoke the others; `logout-all` does. Password reset and password change revoke every
session.

## 4. Which sign-in method belongs to which portal

| Portal | Correct entry point | Wrong entry point result |
|---|---|---|
| Customer | `/auth/customer/request-otp`, `/auth/verify-otp`, social routes | `/auth/login` with `customer` is `400 AUTH_PORTAL_NO_PASSWORD` |
| Driver | `/auth/driver/signup`, `/auth/driver/login`, or `/auth/login` with `X-Auth-Portal: driver` | `/auth/login` without the header is `400 AUTH_PORTAL_REQUIRED` |
| Operator | `/auth/operator/signup`, `/auth/operator/login`, or `/auth/login` with `X-Auth-Portal: operator` | Driver login with an Operator account is `403` |
| Fleet Manager | `/auth/fleet-manager/login` or `/auth/login` with `X-Auth-Portal: operator` | Needs an `ACTIVE` Operator membership, else `403` |
| Admin | `/auth/admin/login` or `/auth/login` with `X-Auth-Portal: admin`, then `/auth/login/mfa` or enrolment | Driver/Operator login with an Admin account is `403` |

## 5. Common frontend rules

1. Keep the access token in memory, not in `localStorage`, on web.
2. Run only one refresh at a time and share the in-flight promise across requests.
3. On web, coordinate refresh between tabs. The browser cookie is shared.
4. Never retry refresh automatically after a network failure. The server may have processed it; the
   old token is then already consumed.
5. On mobile, store the newest refresh token immediately after every refresh.
6. Always send the latest refresh token on logout.
7. `401` from a protected call means refresh once, then retry once. `401` from sign-in or refresh
   means show the sign-in screen.
8. `403` never means "refresh". It means the account, role, portal, permission or membership is not
   allowed. The exception for admins: `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` are solved by
   [step-up](admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up).
