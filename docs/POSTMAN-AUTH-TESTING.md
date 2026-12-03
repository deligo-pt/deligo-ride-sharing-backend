# Postman TVDE Auth Testing Guide

This guide applies to the local TVDE backend. Never point it at production or run OTP delivery against real recipients.

## Import and environment

1. Import `DeliGo Ride-Sharing API.postman_collection.json`.
2. Import `DeliGo-TVDE-Local.postman_environment.json` and select it.
3. Set `baseUrl` to `http://localhost:5000/api/v1` and `serverUrl` to `http://localhost:5000`.
4. Replace variable placeholders with local development test data only. Do not commit real tokens or passwords.

## Shared Auth folder (start here)

The collection's first folder, **Shared Auth (all roles)**, tests every role through the shared endpoints (`/auth/login`, `/auth/verify-otp`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password`). The older per-role folders under **Authentication** still work and are kept for backward compatibility.

Rules the shared routes follow, and the requests assert:

- The role is read from the database, never from the request. A `role` field in a body is ignored.
- Password routes (`login`, `forgot-password`, `reset-password`) need `X-Auth-Portal: driver | operator | admin`. It can only narrow who may use the route: a Driver on the `admin` portal gets `403`, a missing header gets `400 AUTH_PORTAL_REQUIRED`, and the `customer` portal gets `400 AUTH_PORTAL_NO_PASSWORD` (customers sign in with a code).
- `/auth/verify-otp` reads the flow (customer / driver signup / operator signup) from the server-side OTP session. An `X-Auth-Portal` header, if sent, must match it.
- The `operator` portal serves both `TVDE_OPERATOR` and `FLEET_MANAGER`.

Separate test data per role (collection variables, set them locally; use lowercase emails):

| Role            | Variables                                                 |
| --------------- | --------------------------------------------------------- |
| `CUSTOMER`      | `customerEmail`                                           |
| `DRIVER`        | `driverEmail`, `driverPassword`                           |
| `TVDE_OPERATOR` | `operatorEmail`, `operatorPassword`                       |
| `FLEET_MANAGER` | `fleetManagerEmail`, `fleetManagerPassword`               |
| `ADMIN`         | `adminEmail`, `adminPassword`                             |
| `SUPER_ADMIN`   | `superAdminEmail`, `superAdminPassword`                   |
| Signup tests    | `newDriverEmail`, `newOperatorEmail`, `newSignupPassword` |
| Shared          | `otp` (the code you received), `newPassword`              |

Tokens, refresh tokens, reset-session ids and signup-session ids are captured into `<role>AccessToken`, `<role>RefreshToken`, `<role>ResetSessionId`, `driverSignupSessionId` and `operatorSignupSessionId` by the request scripts.

Each password role's folder is meant to run top to bottom: Login → Refresh (body token) → Refresh (portal cookie) → Logout → Forgot password → **set `otp` to the code you received** → Reset password → Login (with the new password) → Change password (back to the original). The last step restores `<role>Password`, so the folder can be run again. Run the folder with a runner that pauses, or run the Forgot and Reset requests by hand.

`Signup OTP (shared verify)` uses an unused `newDriverEmail` / `newOperatorEmail` each run. `Security checks (expected failures)` must all fail the way their test says. Fleet Managers and Admins are never self-registered: an Operator appoints a Fleet Manager and an admin invites an Admin, so create those test accounts locally first. A Fleet Manager can sign in (and refresh) only with an **ACTIVE** `OperatorMember` membership: with none, or a PENDING, SUSPENDED or REMOVED one, login answers `403 This account is not authorized to sign in to this app.` (and `401` for a wrong password), so give the `fleetManagerEmail` account an ACTIVE membership before running its folder.

All `/auth/*` requests that carry a body must be sent as `Content-Type: application/json` (Postman's raw/JSON body does this); `x-www-form-urlencoded` or `form-data` bodies are refused with `415`. Browser clients on another origin can send `X-Auth-Portal` because it is in the CORS allow-list.

`POST /auth/admin/resend-invite` answers `200` with the same message for every e-mail (unknown, non-admin, active, or a pending admin who really gets an invitation), and a second request inside the 60-second cooldown answers `429` for every address.

Local development only: test addresses ending in `@deligo.test` receive the fixed sign-in code `123456`; reset codes are random, so read them from the server log.

## Roles

- `CUSTOMER`: email/phone OTP and social sign-in; no password login or password recovery.
- `DRIVER`: signup OTP, password login, password recovery, change password.
- `TVDE_OPERATOR`: signup OTP, password login, password recovery, change password.
- `FLEET_MANAGER`: self-service signup is not supported; login and password recovery are supported.
- `ADMIN` / `SUPER_ADMIN`: password login, password recovery, change password. Admin login accepts both roles.

## Main workflows

### Customer OTP login

Run `TVDE Auth Module (Verified) / Signup / Registration / Customer OTP request`, then `OTP Verification / Customer verify OTP`. Send exactly one of `email` or `contactNumber`. In development, only configured test email/phone values receive the development OTP `123456`; otherwise use a real local mail/SMS test provider.

The verify response returns `isNewUser`, `user`, and `tokens`. The collection script stores `accessToken`. A mobile response additionally exposes `refreshToken`; web responses keep refresh tokens in the portal HttpOnly cookie.

### Driver or operator signup

Run the role signup request, then the matching verify request. Required fields are `email`, `password`, and a 6-digit `otp`. Signup creates a pending-verification account and is followed by role onboarding.

### Password recovery

For each password role, run:

1. `Forgot Password / <role> forgot password` with `email`.
2. Enter the real received OTP in `otp`.
3. Run `Reset Password / <role> reset password` with `resetSessionId` and `newPassword`.

A recovery response intentionally looks the same for unknown, suspended, social-only, customer, and eligible accounts. In particular, unknown email must not reveal account existence.

No separate recovery verification endpoint exists: the OTP is verified directly by the role-specific reset-password endpoint. Recovery sessions expire after 5 minutes and are route-family-specific.

### Change password and sessions

Use `Change Password` with an authenticated password-bearing role. A successful reset or change revokes every session. Call `Get My Sessions`, `Revoke Specific Session`, or `Logout All Sessions` with the Bearer access token.

Revoke one owned session by setting `sessionId` to a UUID returned by the sessions request. Revoking another user's or unknown session returns 404. Revoking the current session also causes the portal cookie to be cleared.

## Portal refresh cookies

Supported cookies:

- `rt_customer`
- `rt_driver`
- `rt_operator`
- `rt_admin`
- Legacy `refreshToken` is read but not written.

In Postman, cookie jars are normally used automatically. Set `portal` to `customer`, `driver`, `operator`, or `admin` and send `X-Auth-Portal` on refresh/logout when more than one portal cookie exists. Do not add real refresh tokens unless testing the explicit mobile-body transport.

For a web-style refresh, send `{}` and let Postman include the matching cookie. For mobile-body testing, send `refreshToken` and `x-client-platform: mobile`; a new refresh token is returned in JSON and a portal cookie is also set.

## Access-token security

Protected Auth requests use `Authorization: Bearer {{accessToken}}`. Access-token role and account status are checked against the database. A suspended/deleted account or changed token role is rejected. Only `DRIVER` and `TVDE_OPERATOR` pending-verification accounts may use protected endpoints until onboarding finishes.

## Negative test cases

- Invalid credentials: `401`.
- Wrong role: `403`.
- Invalid or expired OTP/reset session: `400`.
- OTP attempts can return `429` after the attempt limit.
- Resend cooldown and hourly limits can return `429`.
- Unknown recovery email: indistinguishable `200` response and no OTP.
- Expired access token: `401`.
- Revoking someone else's session: `404`.
- Redis unavailable on security/rate-limit middleware: `503` with `code: RATE_LIMIT_UNAVAILABLE`.

The rate-limiter unavailable case should only be tested in a disposable local environment by stopping/isolating local Redis. Do not test it against hosted or production infrastructure.

## Test classifications

- **Automatic:** login, refresh with test data, session list, logout-all, invalid credentials, response envelope checks.
- **Manual OTP:** signup, customer OTP, and password recovery. Enter a received development OTP or use the local test provider.
- **Account-state dependent:** pending verification, suspended/deactivated account, social-only account, existing verified account, role mismatch.
