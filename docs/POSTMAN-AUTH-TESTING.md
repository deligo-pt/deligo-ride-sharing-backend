# Postman TVDE Auth Testing Guide

This guide applies to the local TVDE backend. Never point it at production or run OTP delivery against real recipients.

## Import and environment

> **WARNING - do not run the whole collection with the Collection Runner (or `newman run` on the whole file).** It is a set of workflows, not a test suite that runs top to bottom. A blind sequential run will:
> - stop at every step that needs a **code you must supply** (`otp`: sign-up, password reset, administrator invitation) - the e-mail is not delivered to you locally, the code is in the server log;
> - **create and change accounts** (Driver, Operator and administrator sign-ups, invitations, promo codes, support tickets) and leave the data in your database;
> - **change account status** (*Block*, *Approve*, *Reject*, *Change a user's status*, *Logout from all devices*, *Change password*), so later requests may run as a suspended or signed-out account;
> - **need specific seed data and a specific signed-in role** at each step (one signed-in account at a time: a request of another panel returns `403`, and the Fleet Manager and Admin *boundary* requests are *expected* to return `403` or fail when run as the wrong role);
> - need a file chosen by hand in **Upload a single file** / **Upload several files** (Postman cannot ship a file inside the collection), and real provider tokens for the Google / Facebook / Apple sign-in.
>
> Run the **folder or workflow you are working on**, in the order its note gives, signed in as the right role.

1. Import `DeliGo Ride-Sharing API.postman_collection.json`.
2. Import `DeliGo-TVDE-Local.postman_environment.json` and select it.
3. Make the port match (next section).
4. Prepare a test account (see *Local test accounts*) and replace variable placeholders with local development test data only. Do not commit real tokens or passwords.

### Port

**Match the port.** `baseUrl` and `serverUrl` must point at the port the backend really listens on (`PORT` in its `.env`). The two defaults differ:

| Where | Default |
|---|---|
| Backend: `.env.example` and the code default (`src/config/env.ts`) | `PORT=3000` -> `http://localhost:3000` |
| This Postman collection and environment (unchanged) | `5000` -> `http://localhost:5000` |

Out of the box they do **not** match. Pick one: set `PORT=5000` in the backend `.env`, **or** change the environment's `baseUrl` to `http://localhost:3000/api/v1` and `serverUrl` to `http://localhost:3000`. `baseUrl` ends with `/api/v1`; `serverUrl` has no path (only *Health check* uses it). A `connection refused` on *Health check* almost always means a port mismatch. Nothing here changes the backend port.

### Local test accounts

The development seed creates one account per role it can create. It writes to your **local** database only (it refuses a non-local `DATABASE_URL`) and deletes nothing:

```bash
npm run seed:dev        # or: pnpm run seed:dev   (NODE_ENV=development, migrations already applied)
```

The accounts and their passwords are defined in [`prisma/seed.dev.ts`](../prisma/seed.dev.ts) and printed at the end of the run. **These documents never repeat a password: copy it from that output.** A password applies only to an account the seed *created*; an account that already existed keeps its old password.

| Seeded e-mail | Role | State | Use it for |
|---|---|---|---|
| `superadmin@deligo.test` | `SUPER_ADMIN` | Active | Sign in with `portal=admin`. The way to get an Admin: *Invite an administrator*. |
| `customer@deligo.test` | `CUSTOMER` | Active | Code sign-in (no password). In development the code for `@deligo.test` addresses is `123456`. |
| `driver.ready@deligo.test` | `DRIVER` | Active, KYC approved, vehicle approved, **active Operator association and vehicle assignment** | The ride flow (go online, accept, update status). Send its location first (*Update my live location*); the seed does not store one. |
| `driver.pending@deligo.test` | `DRIVER` | Pending, KYC under review | The Admin KYC review requests. |
| `operator.approved@deligo.test` | `TVDE_OPERATOR` | Active, application approved | The Operator panel after approval; it owns the ready Driver. |
| `fleet.pending@deligo.test` | `TVDE_OPERATOR` (the name is historical: it is **not** a Fleet Manager) | Pending, application under review | The Admin onboarding-review requests (approve / reject an Operator). |

The seed also creates the pricing rules, two zones and the promo code `WELCOME20` (20% off, capped at 5.00 EUR), so *Estimate fare*, *Request a ride* and *Validate a promo code* work.

**Roles with no seeded account** - prepare one yourself:

| Role | How to get a local test account |
|---|---|
| `ADMIN` | Sign in as the Super Admin and run **Invite an administrator** (`POST /auth/admin/create`, `role: ADMIN`) with an unused e-mail. With `NODE_ENV=development` and no SMTP credentials the server prints the invitation in its log (`inviteUrl`; the value after `token=`). Put it in `adminInviteToken` and run **Accept invitation - set password**, then sign in with `portal=admin`. |
| `FLEET_MANAGER` | **No API creates one** (see the *Known gaps* in [Frontend/README.md](Frontend/README.md#known-gaps-and-cautions)). A Fleet Manager can sign in only with an **ACTIVE `OperatorMember` membership** of an Operator; without one the sign-in returns `403`. Create three rows in your **local** database by hand: a `User` (`role: FLEET_MANAGER`, `status: ACTIVE`, e-mail verified, a unique `referralCode`), a `CREDENTIALS` `Account` row holding a bcrypt hash of a password you choose, and an `OperatorMember` (`status: ACTIVE`, `tvdeOperatorId` of an approved Operator such as the seeded one). `mkUser` and `mkManager` in [`scripts/test-auth-review-fixes.ts`](../scripts/test-auth-review-fixes.ts) show the exact fields. |
| New Driver / Operator | **Sign up** through the API (folder *01 - Shared Authentication*); the code is printed in the server log. A newly signed-up Driver has **no Operator association** (no API creates one), so it cannot go online until a row is created by hand, the way the seed does for `driver.ready@deligo.test` (see the *Known gaps* in [Frontend/README.md](Frontend/README.md#known-gaps-and-cautions)). |

## Authentication folder (start here)

The collection's folder **01 - Shared Authentication** covers every role through the shared endpoints (`/auth/login`, `/auth/verify-otp`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password`). The older per-role routes (`/auth/driver/login`, `/auth/fleet-manager/*` and so on) still exist as aliases but have no request of their own; see [Frontend/SHARED-AUTHENTICATION.md](Frontend/SHARED-AUTHENTICATION.md).

Rules the shared routes follow, and the requests assert:

- The role is read from the database, never from the request. A `role` field in a body is ignored.
- Password routes (`login`, `forgot-password`, `reset-password`) need `X-Auth-Portal: driver | operator | admin`. It can only narrow who may use the route: a Driver on the `admin` portal gets `403`, a missing header gets `400 AUTH_PORTAL_REQUIRED`, and the `customer` portal gets `400 AUTH_PORTAL_NO_PASSWORD` (customers sign in with a code).
- `/auth/verify-otp` reads the flow (customer / driver signup / operator signup) from the server-side OTP session. An `X-Auth-Portal` header, if sent, must match it.
- The `operator` portal serves both `TVDE_OPERATOR` and `FLEET_MANAGER`.

The collection signs in **one account at a time**. Set these environment variables (local test data only, never real credentials), then run the sign-in request:

| Variable         | Used for                                                                 |
| ---------------- | ------------------------------------------------------------------------ |
| `portal`         | `driver`, `operator` or `admin` (sent as `X-Auth-Portal`); set again from the role after every sign-in |
| `email`          | The account to sign in with or to sign up (lowercase)                    |
| `password`       | The account password (a secret variable)                                 |
| `newPassword`    | The new password for *Reset password* and *Change password*              |
| `otp`            | The code you received (`123456` for `@deligo.test` customers locally)    |

Tokens and session ids are captured by the request scripts into `accessToken`, `authSessionId`, `resetSessionId` and `sessionId`. The refresh token is **not** a variable: it is the HttpOnly `rt_<portal>` cookie that Postman keeps in its cookie jar and sends to *Refresh* and *Logout* by itself.

Suggested order for a password role: Login -> Refresh -> Logout -> Login -> Forgot password -> **set `otp` to the code you received** -> Reset password -> Login (new password) -> Change password. The *Password sign-in* folder also holds three expected-failure checks (missing portal header, wrong password, form-encoded body). Fleet Managers and Admins are never self-registered: an Operator appoints a Fleet Manager and an admin invites an Admin, so create those test accounts locally first. A Fleet Manager can sign in (and refresh) only with an **ACTIVE** `OperatorMember` membership: with none, or a PENDING, SUSPENDED or REMOVED one, login answers `403 This account is not authorized to sign in to this app.` (and `401` for a wrong password).

All `/auth/*` requests that carry a body must be sent as `Content-Type: application/json` (Postman's raw/JSON body does this); `x-www-form-urlencoded` or `form-data` bodies are refused with `415`. Browser clients on another origin can send `X-Auth-Portal` because it is in the CORS allow-list.

`POST /auth/admin/resend-invite` answers `200` with the same message for every e-mail (unknown, non-admin, active, or a pending admin who really gets an invitation), and a second request inside the 60-second cooldown answers `429` for every address.

Local development only: test addresses ending in `@deligo.test` receive the fixed sign-in code `123456`; other codes (Driver/Operator sign-up, password reset) are random: with `NODE_ENV=development` and no SMTP credentials the server prints the e-mail data, including `otpCode`, in its log.

## Roles

- `CUSTOMER`: email/phone OTP and social sign-in; no password login or password recovery.
- `DRIVER`: signup OTP, password login, password recovery, change password.
- `TVDE_OPERATOR`: signup OTP, password login, password recovery, change password.
- `FLEET_MANAGER`: self-service signup is not supported; login and password recovery are supported.
- `ADMIN` / `SUPER_ADMIN`: password login, password recovery, change password. Admin login accepts both roles.

## Main workflows

### Customer OTP login

Run `01 - Shared Authentication / Customer sign-in (code based) / Customer - Request sign-in code`, then `Verify code`. Send exactly one of `email` or `contactNumber`. In development, only configured test email/phone values receive the development OTP `123456`; otherwise use a real local mail/SMS test provider.

The verify response returns `isNewUser`, `user`, and `tokens`. The collection script stores `accessToken`. A mobile response additionally exposes `refreshToken`; web responses keep refresh tokens in the portal HttpOnly cookie.

### Driver or operator signup

Run `Driver - Sign up` or `Operator - Sign up` (folder *Driver and Operator sign-up*), then the shared `Verify code` request. Required fields are `email`, `password`, and a 6-digit `otp`. Signup creates a pending-verification account and is followed by role onboarding.

### Password recovery

For each password role, run:

1. `Password recovery / Forgot password` with `email` (and `portal`).
2. Enter the real received OTP in `otp`.
3. Run `Reset password` with the saved `resetSessionId` and `newPassword`.

A recovery response intentionally looks the same for unknown, suspended, social-only, customer, and eligible accounts. In particular, unknown email must not reveal account existence.

No separate recovery verification endpoint exists: the OTP is verified directly by the role-specific reset-password endpoint. Recovery sessions expire after 5 minutes and are route-family-specific.

### Change password and sessions

Use `Change Password` with an authenticated password-bearing role. A successful reset or change revokes every session. Call `List my active sessions`, `Revoke one of my sessions`, or `Logout from all devices` with the Bearer access token.

Revoke one owned session: `List my active sessions` saves a session that is not the current one in `sessionId`. Revoking another user's or unknown session returns 404. Revoking the current session also causes the portal cookie to be cleared.

## Portal refresh cookies

Supported cookies:

- `rt_customer`
- `rt_driver`
- `rt_operator`
- `rt_admin`
- Legacy `refreshToken` is read but not written.

In Postman, cookie jars are used automatically; the collection never copies a refresh token into a variable. Send `X-Auth-Portal` on refresh/logout when more than one portal cookie exists.

Test scripts cannot read an HttpOnly cookie (`pm.cookies` does not expose it), so the collection checks the `Set-Cookie` **response header** instead: *Login* and *Refresh* assert that `rt_<portal>=...` is set, and *Logout (current session)* asserts that the `rt_<portal>` cookie of the signed-in portal is emptied (`rt_<portal>=;`), already expired (`Expires=Thu, 01 Jan 1970`), has `Path=/api/v1/auth`, and that no other portal's cookie is touched. Use the same host name (`localhost` or `127.0.0.1`, not both) for sign-in and refresh: a host-only cookie is not shared between them.

For a web-style refresh, send `{}` and let Postman include the matching cookie. For mobile-body testing, send `refreshToken` and `x-client-platform: mobile`; a new refresh token is returned in JSON and a portal cookie is also set.

## Access-token security

Protected Auth requests use `Authorization: Bearer {{accessToken}}`. Access-token role and account status are checked against the database. A suspended/deleted account or changed token role is rejected. Only `DRIVER` and `TVDE_OPERATOR` pending-verification accounts may use protected endpoints until onboarding finishes.

## Negative test cases

- Invalid credentials: `401`.
- Wrong role: `403`.
- Sign-in OTP (`/auth/verify-otp`): an unknown or expired `authSessionId` returns `404 NOT_FOUND`; a wrong or expired code returns `400 BAD_REQUEST`.
- Password reset OTP (`/auth/reset-password`): an invalid or expired `resetSessionId` returns `400 BAD_REQUEST`; a wrong or expired code returns `400 BAD_REQUEST`.
- Both flows: the fifth wrong attempt returns `429 RATE_LIMIT_EXCEEDED` and the OTP session ends, so a new code must be requested.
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
