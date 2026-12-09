# Authentication and Roles

## Navigation

- Roles and Portals, then Authorization and Roles
- The Sign-in Flows, Code Lifetimes and Limits, Account Linking
- X-Auth-Portal, Access Token, Refresh Cookie
- Logout and Sessions, Password Recovery, Account Status Restrictions
- Protecting Routes in the Frontend, Authentication Errors
- Legacy and Deprecated Routes
- API Reference (all authentication endpoints)

Related Documentation: Getting Started, API Error Handling, User and Profile, Real-time Communication (Socket.IO), Known Backend Behaviours.

One authentication system serves all six roles. This page explains the concepts; the endpoint reference is at the bottom.

## 1. Roles and portals

A **portal** is a group of roles that share one web app and therefore one refresh cookie.

| Role | Portal | How the user signs in | Self-registration | Refresh cookie |
|---|---|---|---|---|
| `CUSTOMER` | `customer` | 6-digit code by e-mail or SMS, or Google / Facebook / Apple. **No password.** | Yes: the first successful code creates the account. | `rt_customer` |
| `DRIVER` | `driver` | E-mail + password | Yes: sign-up with e-mail, password and a code. | `rt_driver` |
| `TVDE_OPERATOR` | `operator` | E-mail + password | Yes: sign-up with e-mail, password and a code. | `rt_operator` |
| `FLEET_MANAGER` | `operator` | E-mail + password | **No.** Appointed by an Operator. Needs an ACTIVE membership to sign in. | `rt_operator` |
| `ADMIN` | `admin` | E-mail + password | **No.** Invited by an Admin. | `rt_admin` |
| `SUPER_ADMIN` | `admin` | E-mail + password | **No.** Invited by a Super Admin. | `rt_admin` |

The role always comes from the database, never from anything the client sends. A `role` field in a request body is ignored.

### Authorization and Roles

Every protected route first runs `authenticate`: it reads `Authorization: Bearer <accessToken>` and checks the token, the account and the session in the database. Then the route may require one or more roles.

| Rule | Behaviour |
|---|---|
| No token, or an invalid token | `401 UNAUTHORIZED`. |
| The role in the token no longer matches the database | `401` "Your access has changed. Please sign in again." |
| The role is not allowed for the route | `403 FORBIDDEN` ("Access denied. Required roles: ..."). |
| `SUPER_ADMIN` on a route that allows `ADMIN` | Allowed. A Super Admin can call every Admin route. |
| `ADMIN` on a route that allows only `SUPER_ADMIN` | Not allowed (`403`). |
| Ownership (a ride, a ticket, a vehicle) | Checked in the service, not by role. Reading someone else's record is usually `404`; changing it is `403`. |

**Panels, roles and portals**

| Panel | Roles that use it | Portal value | Notes |
|---|---|---|---|
| Customer Panel | `CUSTOMER` | `customer` (no password sign-in) | Code or social sign-in. |
| Driver Panel | `DRIVER` | `driver` | |
| TVDE Operator Panel | `TVDE_OPERATOR` | `operator` | |
| Fleet Manager Panel | `FLEET_MANAGER` | `operator` | Shares the portal and cookie with the Operator. |
| Admin Panel | `ADMIN`, `SUPER_ADMIN` | `admin` | |
| Super Admin Panel | `SUPER_ADMIN` | `admin` | The same sign-in as the Admin Panel; Super Admin only features are listed in the Super Admin Panel Guide. |

**Which roles can call which APIs**

| API group | Customer | Driver | TVDE Operator | Fleet Manager | Admin | Super Admin |
|---|---|---|---|---|---|---|
| Sign-in, sign-up, refresh, password recovery | Public | Public | Public | Public | Public | Public |
| Profile (read), push token, notifications, uploads, support tickets, emergency contacts, reviews | Yes | Yes | Yes | Yes | Yes | Yes |
| Profile update | Yes | Yes (Driver fields) | `400` | `400` | `400` | `400` |
| Add a contact (e-mail or phone) | Yes | - | - | - | - | - |
| Fare estimate, ride request, nearby drivers, recurring rides, promo validation | Yes | - | - | - | - | - |
| Accept a ride, update ride status, location | - | Yes | - | - | - | - |
| List, read, cancel and share rides | Yes | Yes | - | - | List and read | List and read |
| Trigger an SOS alert | Yes | Yes | - | - | - | - |
| Driver dashboard, eligibility, history, KYC submission, read-only vehicle | - | Yes | - | - | - | - |
| Operator onboarding | - | - | Yes | - | - | - |
| KYC review, vehicle document verification and approval, vehicle lifecycle actions, user list and status, promotions, pricing, finance, analytics, SOS resolution, ticket updates, broadcast, admin cancel | - | - | - | - | Yes | Yes |
| Invite an Admin | - | - | - | - | Yes | Yes |
| Invite a Super Admin, change an administrator's status | - | - | - | - | - | Yes |

Each module page lists the exact role for each endpoint. If this table and a module page differ, the module page and the backend code win.

## 2. The sign-in flows

**Customer (code based)**

1. `POST /auth/customer/request-otp` with `{ email }` **or** `{ contactNumber }` -> `authSessionId`.
2. The user types the 6-digit code. (Optional: `POST /auth/customer/resend-otp`, 60-second cooldown.)
3. `POST /auth/verify-otp` with `{ authSessionId, otp, email | contactNumber }` -> `200` (existing customer) or `201` (new account), with `data.user`, `data.tokens.accessToken` and the refresh cookie.
4. Alternatively `POST /auth/google`, `/auth/facebook` or `/auth/apple` with the provider token.

**Driver / Operator sign-up**

1. `POST /auth/driver/signup` or `/auth/operator/signup` with `{ email, password }` -> `authSessionId` (a code is e-mailed; nothing is saved yet).
2. `POST /auth/verify-otp` with `{ authSessionId, otp, email }` -> `201`, the account is created and the user is signed in.
3. The account starts as `PENDING_VERIFICATION`. It can sign in and use its onboarding APIs (KYC / Operator onboarding) until an Admin approves it.

**Password sign-in (Driver, Operator, Fleet Manager, Admin, Super Admin)**

`POST /auth/login` with header `X-Auth-Portal` and `{ email, password, rememberMe? }` -> `200` with `data.user`, `data.tokens.accessToken` and the refresh cookie.

**Admin invitation**

An Admin calls `POST /auth/admin/create`; the invited person receives an e-mail link containing a token and calls `POST /auth/admin/set-password` with it, then signs in normally. `POST /auth/admin/resend-invite` re-sends a lost invitation.

### Code lifetimes and limits

These are the server defaults (the lifetimes can be changed by configuration).

| What | Value |
|---|---|
| A code is valid for | 300 seconds (5 minutes). After that, verify returns `400` "Verification code has expired". Request a new code with resend. |
| The verification session (`authSessionId`) lives | 900 seconds from the first request. After that, verify and resend return `404`: start again. |
| Resend | At most **3** resends per session, with a **60-second** cooldown between sends. A resend replaces the previous code and does not extend the session. |
| Wrong codes | **5** tries per session. The fifth wrong try ends the session and returns `429` with `meta.attemptsRemaining: 0`. |
| Code requests | **60-second** cooldown per contact and **5 codes per hour** per contact. The hourly quota is shared by every flow that sends a code to that contact (sign-in, sign-up, resend, password recovery, contact verification). |

**`Retry-After` and `429`.** Only the rate-limit middleware sets a `Retry-After` header. The code-sending limits above are enforced by the code service instead, so those `429` responses have **no `Retry-After` header**:

| `429` caused by | `Retry-After` header | How to get the wait |
|---|---|---|
| Request-limit middleware (too many requests from an IP / for an e-mail) | Yes (seconds) | Read the header. |
| Code **request** cooldown ("Please wait before requesting another verification code.") | No | The message has no seconds: use a fixed 60-second countdown. |
| Hourly code quota ("Too many OTP requests. Please try again after an hour.") | No | Tell the user to try again in an hour. |
| Code **resend** cooldown ("Please wait N seconds before requesting a new OTP") | No | Read `N` from the message. |
| Resend limit reached, or five wrong codes | No | Not a countdown: the session is finished. Start again. |

### Account linking (Customer social sign-in)

`POST /auth/google`, `/auth/facebook` and `/auth/apple` can sign the user into a Customer account that already exists. What happens depends on the e-mail address the provider returns:

| Provider e-mail | Result |
|---|---|
| **Verified** by the provider, and an existing **Customer** account has this e-mail | The user is signed into that existing account and the provider is linked to it. No new account is created. |
| **Verified**, and the existing account's own e-mail was **never verified** | Same as above, but the server first *claims* the account for the person who proved the e-mail: the account's other sign-in methods (other linked providers) and its **phone number** and push token are removed, and **all its sessions end**. Only the provider just used stays linked. |
| **Not verified** by the provider, and any account already has this e-mail | `409 CONFLICT`. The user must sign in with an e-mail code, Google or Apple instead. |
| **Verified**, and the existing account is **not a Customer** | `403 FORBIDDEN` ("Social login is not allowed for this account."). |

A suspended or deactivated Customer account is refused with `403`.

**Warning:** because a verified provider e-mail links to the existing account, a sign-in with a verified e-mail can remove another sign-in method (and the phone number) of an account whose e-mail was never verified. A user signed in on another device with the removed methods is signed out.

## 3. `X-Auth-Portal`

- **Required** on `POST /auth/login`, `/auth/forgot-password` and `/auth/reset-password`. Values: `driver`, `operator`, `admin`. Missing -> `400 AUTH_PORTAL_REQUIRED`; `customer` -> `400 AUTH_PORTAL_NO_PASSWORD`; anything else -> `400` "Unknown portal".
- It only **narrows** who may use the route: `driver` accepts only `DRIVER`, `operator` accepts `TVDE_OPERATOR` and `FLEET_MANAGER`, `admin` accepts `ADMIN` and `SUPER_ADMIN`. A correct password for another portal's role gets `403 FORBIDDEN` ("This account is not authorized to sign in to this app.").
- Optional on `/auth/verify-otp` (if sent it must match the flow of the code session) and on `/auth/refresh` / `/auth/logout` (selects which portal cookie to use when several are present).
- Each app should hard-code its own portal value. Never let the user choose it.

## 4. Access token

- Returned as `data.tokens.accessToken` with `expiresIn` (seconds, currently `900`).
- Send it as `Authorization: Bearer <accessToken>`. Keep it **in memory** (a variable/store), not in `localStorage`.
- The server re-checks the account on **every** request (status, role, session still live). So a suspended user or a revoked session gets `401` even if the token has not expired.
- Do not decode the token for authorization decisions; use `data.user.role` from the sign-in response (and `GET /profile/me`) to choose the UI. The server enforces permissions anyway.

## 5. Refresh cookie

- Name `rt_<portal>`. `HttpOnly`, `Path=/api/v1/auth` (the browser only sends it to `/auth/*`), `SameSite=Lax` by default (deployments may set `strict` or `none`; `none` forces `Secure`), `Secure` in production.
- Lifetime: 1 day, or 30 days when the user signed in with `rememberMe: true` (social sign-in defaults to remember-me). Customer code sign-in and sign-ups use 1 day.
- **Rotation:** every refresh issues a new cookie and invalidates the old token. Re-using an old token is detected and ends the session (`401`).
- **Web:** call `POST /auth/refresh` with an **empty JSON body** `{}` and credentials included. The response has `data.tokens.accessToken` and `expiresIn` only - no refresh token in the JSON.
- **Several portals in one browser:** if the user is signed in to more than one portal on the same host, send `X-Auth-Portal` on refresh/logout; otherwise the server answers `400 AMBIGUOUS_PORTAL`. Note that the Operator and the Fleet Manager share the `operator` portal, hence one `rt_operator` cookie: they cannot be signed in at the same time in one browser profile.
- **Native apps (not browsers):** send `X-Client-Platform: mobile` (or `android` / `ios`) or `includeRefreshToken: true`. The refresh token is then **also** in `data.tokens.refreshToken`; store it in the platform's secure storage and send it as `{ "refreshToken": "..." }` to `POST /auth/refresh`.
- `/auth/refresh-token` is the original name of `/auth/refresh` and behaves identically.

### Recommended client behaviour

1. On app start call `POST /auth/refresh`. `200` -> store the access token in memory and load `GET /profile/me`. `401` -> show the sign-in screen.
2. Before the access token expires (or on the first `401`), refresh once, then retry the failed request once. Make refresh **single-flight** (all concurrent requests wait for the same refresh call), because the rotating cookie would make parallel refreshes fail.
3. If the refresh itself returns `401`, clear the state and go to sign-in.

## 6. Logout and sessions

| Action | API | Effect |
|---|---|---|
| Log out this device | `POST /auth/logout` | Revokes the current session, blacklists the access token, clears the cookie. Works even with an expired access token (cookie only). Always `200`. |
| Log out everywhere | `POST /auth/logout-all` | Revokes every session of the account. |
| List devices | `GET /auth/sessions` | `data.sessions[]` with `id`, `isCurrent`, `userAgent`, `ipAddress`, `rememberMe`, `createdAt`, `expiresAt`. No tokens. |
| Remove one device | `DELETE /auth/sessions/:sessionId` | Revokes it. Revoking the current one is a logout. Someone else's id -> `404`. |
| Change password | `POST /auth/change-password` | Ends **all** sessions, including this one: send the user to sign-in. |
| Reset password | see below | Ends all sessions. |

## 7. Password recovery (not for Customers)

1. `POST /auth/forgot-password` with `X-Auth-Portal` and `{ email }` -> always `200` with `data.result.resetSessionId`, the same answer whether or not the account exists. Show a neutral message ("If an account exists, a code was sent").
2. The user types the code from the e-mail (valid 5 minutes, 5 tries).
3. `POST /auth/reset-password` with the same `X-Auth-Portal` and `{ resetSessionId, otp, password }` -> `200`. All sessions end; send the user to sign-in.

## 8. Account status restrictions

| Account state | Sign-in | Using an existing token |
|---|---|---|
| `ACTIVE` | allowed | allowed |
| `PENDING_VERIFICATION` | **Driver and Operator only** (to finish onboarding). Other roles: `403` "Your account is not active yet." | same |
| `SUSPENDED` | `403` "Your account has been suspended. Please contact customer support." | `401` "This account is not active..." |
| `DEACTIVATED` | `403` "Your account has been deactivated." | `401` |
| deleted | `401` invalid credentials / `403` "This account is not available." | `401` |
| Fleet Manager without an ACTIVE Operator membership | `403` "This account is not authorized to sign in to this app." (the same message as a role mismatch, so membership details are not revealed) | refresh -> `401` "Your access has changed. Please sign in again." |

Operators and Drivers who are still `PENDING_VERIFICATION` can call only the APIs of their role (for example onboarding); business APIs may refuse them.

## 9. Protecting routes in the frontend

- Route guard: signed in? (access token in memory / refresh succeeded) and `user.role` allowed for this screen?
- Role -> app mapping: `CUSTOMER` -> customer app, `DRIVER` -> driver app, `TVDE_OPERATOR`/`FLEET_MANAGER` -> operator portal, `ADMIN`/`SUPER_ADMIN` -> back office.
- A `403` after a successful sign-in means "right account, wrong action" (show "not allowed"); a `401` means "sign in again".
- Never rely on hiding a button for security: the server decides.

## 10. Authentication errors

| Situation | Status | `code` | UI |
|---|---|---|---|
| Wrong e-mail or password | 401 | `UNAUTHORIZED` | "Invalid credentials" (never say which part) |
| Wrong portal / role / account not allowed | 403 | `FORBIDDEN` | use `message` |
| Missing portal header | 400 | `AUTH_PORTAL_REQUIRED` | programming error |
| Wrong code, or code past its 5-minute expiry | 400 | `BAD_REQUEST` | show `meta.attemptsRemaining` |
| Verification session expired or unknown | 404 | `NOT_FOUND` | start the sign-in / sign-up again |
| Too many wrong codes / resend too fast | 429 | `RATE_LIMIT_EXCEEDED` | countdown from `Retry-After` when the header is present; code-sending limits send no header (see *Code lifetimes and limits*) |
| Expired / revoked access token | 401 | `UNAUTHORIZED` | refresh once, then sign in |
| Not JSON | 415 | `UNSUPPORTED_MEDIA_TYPE` | programming error |

Full list: API Error Handling.

## Legacy and deprecated routes

Both groups below run the same code as the canonical route, and new frontends must use the canonical route. They differ in one respect: only the **deprecated** group answers with a `Deprecation: true` header (and a `Link: <successor>; rel="successor-version"` header). The **supported aliases** answer with no such header, so do not rely on the header to detect them.

**Deprecated (the response carries a `Deprecation` header)**

| Deprecated route | Use instead |
|---|---|
| `POST /auth/fleet-manager/signup`, `/auth/fleet-manager/resend-otp`, `/auth/fleet-manager/verify-otp` | `/auth/operator/signup`, `/auth/operator/resend-otp`, `/auth/verify-otp`. These create an **Operator**, not a Fleet Manager (Fleet Managers cannot self-register). |
| `POST /auth/fleet-manager/login` | `POST /auth/login` + `X-Auth-Portal`. The header is sent **only when an Operator signs in** through this route; a Fleet Manager signing in gets no header. |
| `GET`, `PATCH` and `POST` `/fleet/onboarding/*` | `/operator/onboarding/*` (TVDE Operator Panel Guide) |

**Supported aliases (no `Deprecation` header)**

| Alias | Canonical route |
|---|---|
| `POST /auth/driver/login`, `/auth/operator/login`, `/auth/admin/login` | `POST /auth/login` + `X-Auth-Portal` |
| `POST /auth/{driver,operator,fleet-manager,admin}/forget-password` | `POST /auth/forgot-password` |
| `POST /auth/{driver,operator,fleet-manager,admin}/reset-password` | `POST /auth/reset-password` |
| `POST /auth/customer/verify-otp`, `/auth/driver/verify-otp`, `/auth/operator/verify-otp` | `POST /auth/verify-otp`. Same body. Each accepts only a code session started by its own flow (customer, driver or operator); a code from another flow gets `400 OTP_FLOW_MISMATCH`. |
| `POST /auth/refresh-token` | `POST /auth/refresh` |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Customer - Request sign-in code | POST | `/api/v1/auth/customer/request-otp` | Customer Panel |
| Customer - Resend sign-in code | POST | `/api/v1/auth/customer/resend-otp` | Customer Panel |
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | POST | `/api/v1/auth/verify-otp` | Customer Panel, Driver Panel, TVDE Operator Panel |
| Customer - Sign in with Google | POST | `/api/v1/auth/google` | Customer Panel |
| Customer - Sign in with Facebook | POST | `/api/v1/auth/facebook` | Customer Panel |
| Customer - Sign in with Apple | POST | `/api/v1/auth/apple` | Customer Panel |
| Driver - Sign up (step 1: send code) | POST | `/api/v1/auth/driver/signup` | Driver Panel |
| Driver - Resend sign-up code | POST | `/api/v1/auth/driver/resend-otp` | Driver Panel |
| Operator - Sign up (step 1: send code) | POST | `/api/v1/auth/operator/signup` | TVDE Operator Panel |
| Operator - Resend sign-up code | POST | `/api/v1/auth/operator/resend-otp` | TVDE Operator Panel |
| Login - Driver / Operator / Fleet Manager / Admin | POST | `/api/v1/auth/login` | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| Forgot password - request reset code | POST | `/api/v1/auth/forgot-password` | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| Reset password - set a new password with the code | POST | `/api/v1/auth/reset-password` | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| Refresh access token (cookie) | POST | `/api/v1/auth/refresh` | All panels |
| Logout (current session) | POST | `/api/v1/auth/logout` | All panels |
| Logout from all devices | POST | `/api/v1/auth/logout-all` | All panels |
| List my active sessions | GET | `/api/v1/auth/sessions` | All panels |
| Revoke one of my sessions | DELETE | `/api/v1/auth/sessions/:sessionId` | All panels |
| Change password | POST | `/api/v1/auth/change-password` | All panels |

## API Reference

### Customer - Request sign-in code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/customer/request-otp` |
| **Purpose** | Starts a Customer sign-in or sign-up by sending a 6-digit code to an e-mail address or a Portuguese mobile number. |
| **Used by** | Customer Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Customer sign-in (code based) › Customer - Request sign-in code |

Starts a Customer sign-in **or** sign-up (customers have no password). Send exactly one of `email` or `contactNumber` (Portuguese mobile number). A 6-digit code is delivered by e-mail or SMS.

Local development only (server started with `NODE_ENV=development`; an unset `NODE_ENV` counts as production): addresses ending in `@deligo.test` and phone numbers `+35191000000X` (`X` is any single digit) receive the fixed code `123456` and nothing is sent. This never applies in other environments.

**Next:** call *Verify code* with the code the user received.

**Request body**

```json
{
  "email": "user@example.com"
}
```

- Send exactly one of `email` or `contactNumber`.
- `referralCode` (string, optional) links a new account to a referrer.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Neither or both of `email` / `contactNumber` were sent, or the value is malformed. |
| 429 | `RATE_LIMIT_EXCEEDED` | 60-second resend cooldown, 5 codes per hour per contact, or the auth rate limiter. |
| 400 | `BAD_REQUEST` | Unknown `referralCode`. |

**Frontend integration notes (recommendations)**

- Keep `authSessionId` in memory for the next step and start a 60-second resend countdown.
- The same screen serves new and existing Customers: the response does not say which one it is.

Related Documentation: API Error Handling.

### Customer - Resend sign-in code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/customer/resend-otp` |
| **Purpose** | Sends a new code for an open Customer sign-in session. |
| **Used by** | Customer Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Customer sign-in (code based) › Customer - Resend sign-in code |

Sends a new code for the sign-in session created by *Request sign-in code*. Subject to the 60-second cooldown and the 3-resend limit per session.

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
  "email": "user@example.com"
}
```

- `email` / `contactNumber` are optional; if sent they must match the session.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code resent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | The session has expired or is unknown ("Signup session expired or not found"). Start again. |
| 400 | `BAD_REQUEST` | The contact does not match the session. |
| 429 | `RATE_LIMIT_EXCEEDED` | Wait for the cooldown (`message` says how many seconds) or the resend limit was reached. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Enable the button only after the cooldown. After three resends, or a `404`, send the user back to the first step.

Related Documentation: API Error Handling.

### Verify code - Customer sign-in/sign-up and Driver/Operator sign-up

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/verify-otp` |
| **Purpose** | Checks the 6-digit code, then signs the user in. For a new account it creates the account first. |
| **Used by** | Customer Panel, Driver Panel, TVDE Operator Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` (optional) |
| **Postman** | 01 - Shared Authentication › Customer sign-in (code based) › Verify code - Customer sign-in/sign-up and Driver/Operator sign-up |

The **one** code-verification endpoint. The flow (Customer sign-in/sign-up, Driver sign-up or Operator sign-up) is read from the server-side session identified by `authSessionId`; the client never states a role.

- Customer, existing account: `200`. Customer, new account: `201`.
- Driver / Operator sign-up: `201`.

On success the response contains the access token, and the refresh token is set by the server as an HttpOnly cookie (`rt_<portal>`).

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
  "otp": "123456",
  "email": "user@example.com"
}
```

- `otp` is exactly 6 digits.
- Customer by phone: send `contactNumber` instead of `email`. Exactly one is required.
- `includeRefreshToken: true` (boolean, optional) asks for the refresh token in the JSON (native apps only).

**Success response** - `200 (existing customer) or 201 (new customer / driver / operator)`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully | Account created and verified successfully | Account verified and created successfully",
  "data": {
    "user": {
      "id": "<uuid>",
      "email": "user@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "DRIVER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "AB12CD34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-12-01T09:00:00.000Z"
    },
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    },
    "isNewUser": false
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | The session has expired or is unknown (customer sign-in: "Verification session expired or not found"; Driver / Operator sign-up: "Signup session expired or not found"). Start again. |
| 400 | `BAD_REQUEST` | Wrong code (`meta.attemptsRemaining` tells how many tries are left), contact mismatch, or a code past its 5-minute expiry ("Verification code has expired"; request a new code). |
| 429 | `RATE_LIMIT_EXCEEDED` | Five wrong codes end the session (`meta.attemptsRemaining: 0`); also the auth rate limiter. |
| 403 | `FORBIDDEN` | Account inactive or suspended; session belongs to a different app (portal header mismatch). |
| 409 | `CONFLICT` | A user with this e-mail / phone already exists (sign-up race). |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Use the status to tell the cases apart: `200` an existing Customer signed in, `201` a new account was created.
- Store `data.tokens.accessToken` in memory only. The refresh cookie is set by the server (web) or returned in the JSON for native apps that ask for it.
- Show `meta.attemptsRemaining` after a wrong code.

Related Documentation: API Error Handling.

### Customer - Sign in with Google

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/google` |
| **Purpose** | Signs a Customer in, or creates the account, with a Google ID token obtained by the Google sign-in SDK. |
| **Used by** | Customer Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Customer sign-in (social) › Customer - Sign in with Google |

Customer social sign-in with a Google **ID token** obtained by the client SDK. The server verifies the token with Google, so a real token is needed.

**Request body**

```json
{
  "idToken": "<googleIdToken>",
  "preferredLanguage": "EN",
  "rememberMe": true
}
```

- `preferredLanguage`: `EN` | `PT` (default `EN`). `rememberMe` default `true` (30-day refresh cookie).
- `referralCode` and `includeRefreshToken` are optional.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in with Google successfully",
  "data": {
    "user": {
      "id": "<uuid>",
      "email": "user@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "CUSTOMER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "AB12CD34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-12-01T09:00:00.000Z"
    },
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Invalid Google token or the server has no Google audiences configured. |
| 403 | `FORBIDDEN` | Social login is not allowed for this account (not a customer) or it is suspended/deactivated. |
| 409 | `CONFLICT` | An account with this e-mail already exists under another sign-in method. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Send the ID token from the SDK as it is. The server verifies it with Google, so this call needs a real token.
- See Account linking (Customer social sign-in) for what happens when the e-mail already exists.

Related Documentation: API Error Handling.

### Customer - Sign in with Facebook

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/facebook` |
| **Purpose** | Signs a Customer in, or creates the account, with a Facebook access token obtained by the Facebook sign-in SDK. |
| **Used by** | Customer Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Customer sign-in (social) › Customer - Sign in with Facebook |

Customer social sign-in with a Facebook **access token**. The server verifies the token with Facebook, so a real token is needed.

**Request body**

```json
{
  "accessToken": "<facebookAccessToken>",
  "preferredLanguage": "EN",
  "rememberMe": true
}
```

- Same optional fields as Google sign-in.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in with Facebook successfully",
  "data": {
    "user": {
      "id": "<uuid>",
      "email": "user@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "CUSTOMER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "AB12CD34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-12-01T09:00:00.000Z"
    },
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Facebook authentication is not configured on the server. |
| 401 | `UNAUTHORIZED` | Facebook rejected the token or could not be reached. |
| 403 | `FORBIDDEN` | Social login is not allowed for this account, or it is suspended/deactivated. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Send the access token from the SDK as it is. The server verifies it with Facebook, so this call needs a real token.

Related Documentation: API Error Handling.

### Customer - Sign in with Apple

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/apple` |
| **Purpose** | Signs a Customer in, or creates the account, with an Apple identity token obtained by the Apple sign-in SDK. |
| **Used by** | Customer Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Customer sign-in (social) › Customer - Sign in with Apple |

Customer social sign-in with an Apple **identity token**. The server verifies the token with Apple, so a real token is needed.

**Request body**

```json
{
  "idToken": "<appleIdToken>",
  "user": {
    "firstName": "Ana",
    "lastName": "Silva"
  },
  "preferredLanguage": "EN",
  "rememberMe": true
}
```

- `user` is optional: Apple only sends the name on the first sign-in.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in with Apple successfully",
  "data": {
    "user": {
      "id": "<uuid>",
      "email": "user@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "CUSTOMER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "AB12CD34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-12-01T09:00:00.000Z"
    },
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Invalid Apple token, missing `sub` claim, or audiences not configured. |
| 403 | `FORBIDDEN` | Social login is not allowed for this account, or it is suspended/deactivated. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Send the identity token as it is. Apple provides the name only on the first sign-in: send it in `user` then, because it cannot be requested again.

Related Documentation: API Error Handling.

### Driver - Sign up (step 1: send code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/driver/signup` |
| **Purpose** | Starts a Driver sign-up and e-mails a 6-digit code. Nothing is stored until the code is verified. |
| **Used by** | Driver Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Driver and Operator sign-up › Driver - Sign up (step 1: send code) |

Creates a pending Driver sign-up session and e-mails a 6-digit code. Nothing is stored in the database until the code is verified. The e-mail must not belong to an existing account. The password must satisfy the policy (8-72 characters, upper case, lower case, digit and special character).

**Next:** call *Verify code* (`/auth/verify-otp`). After that, complete Driver KYC. Vehicle management is handled by the Operator/Fleet Manager.

**Request body**

```json
{
  "email": "user@example.com",
  "password": "Str0ng!Passw0rd"
}
```

- `password`: 8-72 characters with an uppercase letter, a lowercase letter, a digit and a special character.
- `referralCode` (string, optional).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | A user with this e-mail address already exists. |
| 422 | `VALIDATION_ERROR` | Invalid e-mail or weak password. |
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown / hourly code quota / auth rate limiter. |

**Frontend integration notes (recommendations)**

- Use an e-mail address that no account uses yet, and a password that satisfies the policy.
- Next, call *Verify code* with the same `authSessionId`, then continue with Driver KYC (see Driver and KYC). Vehicle management is Operator/Fleet Manager only.

Related Documentation: API Error Handling.

### Driver - Resend sign-up code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/driver/resend-otp` |
| **Purpose** | Sends a new code for an open Driver sign-up session. |
| **Used by** | Driver Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Driver and Operator sign-up › Driver - Resend sign-up code |

Sends a new code for the Driver sign-up session in `authSessionId`. 60-second cooldown, 3 resends per session.

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01"
}
```

- `email` (optional) must match the session if sent.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code resent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | The signup session has expired or is unknown ("Signup session expired or not found"). Restart sign-up. |
| 400 | `BAD_REQUEST` | The contact does not match the signup session. |
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown (`message` says how many seconds) or the 3-resend limit. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Same cooldown and limits as *Customer - Resend sign-in code*.

Related Documentation: API Error Handling.

### Operator - Sign up (step 1: send code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/operator/signup` |
| **Purpose** | Starts an Operator sign-up and e-mails a 6-digit code. Nothing is stored until the code is verified. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Driver and Operator sign-up › Operator - Sign up (step 1: send code) |

Creates a pending Operator sign-up session and e-mails a 6-digit code. Nothing is stored in the database until the code is verified. The e-mail must not belong to an existing account. The password must satisfy the policy (8-72 characters, upper case, lower case, digit and special character).

**Next:** call *Verify code* (`/auth/verify-otp`). After that, complete onboarding (Operator onboarding).

**Request body**

```json
{
  "email": "user@example.com",
  "password": "Str0ng!Passw0rd"
}
```

- `password`: 8-72 characters with an uppercase letter, a lowercase letter, a digit and a special character.
- `referralCode` (string, optional).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | A user with this e-mail address already exists. |
| 422 | `VALIDATION_ERROR` | Invalid e-mail or weak password. |
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown / hourly code quota / auth rate limiter. |

**Frontend integration notes (recommendations)**

- Use an e-mail address that no account uses yet, and a password that satisfies the policy.
- Next, call *Verify code* with the same `authSessionId`, then continue with Operator Onboarding.

Related Documentation: API Error Handling.

### Operator - Resend sign-up code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/operator/resend-otp` |
| **Purpose** | Sends a new code for an open Operator sign-up session. |
| **Used by** | TVDE Operator Panel |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Driver and Operator sign-up › Operator - Resend sign-up code |

Sends a new code for the Operator sign-up session in `authSessionId`. 60-second cooldown, 3 resends per session.

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01"
}
```

- `email` (optional) must match the session if sent.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code resent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "EMAIL",
    "maskedTarget": "u***@example.com",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | The signup session has expired or is unknown ("Signup session expired or not found"). Restart sign-up. |
| 400 | `BAD_REQUEST` | The contact does not match the signup session. |
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown (`message` says how many seconds) or the 3-resend limit. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Same cooldown and limits as *Customer - Resend sign-in code*.

Related Documentation: API Error Handling.

### Login - Driver / Operator / Fleet Manager / Admin

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/login` |
| **Purpose** | Signs in a Driver, Operator, Fleet Manager, Admin or Super Admin with e-mail and password. |
| **Used by** | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` |
| **Postman** | 01 - Shared Authentication › Password sign-in › Login - Driver / Operator / Fleet Manager / Admin |

The shared password login. **`X-Auth-Portal` is required** and only narrows who may use the route: `driver` -> DRIVER, `operator` -> TVDE_OPERATOR or FLEET_MANAGER, `admin` -> ADMIN or SUPER_ADMIN. The role itself always comes from the database.

Customers have no password: they use *Customer - Request sign-in code*.

A Fleet Manager can only sign in with an ACTIVE Operator membership.

**Request body**

```json
{
  "email": "user@example.com",
  "password": "Str0ng!Passw0rd",
  "rememberMe": false
}
```

- `rememberMe` (boolean, default `false`): `true` keeps the refresh cookie for 30 days instead of 1 day.
- `includeRefreshToken: true` (optional) returns the refresh token in the JSON (native apps only).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully",
  "data": {
    "user": {
      "id": "<uuid>",
      "email": "user@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "DRIVER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "EN",
      "referralCode": "AB12CD34",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-12-01T09:00:00.000Z"
    },
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `AUTH_PORTAL_REQUIRED` | `X-Auth-Portal` header missing. |
| 400 | `AUTH_PORTAL_NO_PASSWORD` | `X-Auth-Portal: customer` (customers have no password). |
| 400 | `BAD_REQUEST` | Unknown portal value. |
| 401 | `UNAUTHORIZED` | Wrong e-mail or password (`Invalid credentials`, same answer for unknown e-mail). |
| 403 | `FORBIDDEN` | Correct credentials but the role does not belong to this portal; account suspended / deactivated / not active yet; Fleet Manager without an ACTIVE membership. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Body is not `application/json` (form-encoded logins are refused). |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many attempts from this IP / for this e-mail (15-minute window). |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Validation rules (backend)**

- The body must be JSON (`Content-Type: application/json`). A form-encoded body is refused with `415 UNSUPPORTED_MEDIA_TYPE` before any credential is read.
- `X-Auth-Portal` is checked before the credentials. A missing header answers `400 AUTH_PORTAL_REQUIRED`.

**Business rules (backend)**

- A wrong password and an unknown e-mail give the same `401 UNAUTHORIZED` ("Invalid credentials"), so the UI must not say which part was wrong.
- A correct password for a role that does not belong to the portal answers `403 FORBIDDEN`.

**Side effects**

- Creates a session and sets the refresh cookie `rt_<portal>`.

**Frontend integration notes (recommendations)**

- Hard-code the portal value in each app.
- Send the `Content-Type: application/json` header; a form post fails with `415`.
- After sign-in, call `GET /profile/me` and store the role to choose the UI.

Related Documentation: API Error Handling.

### Forgot password - request reset code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/forgot-password` |
| **Purpose** | Starts a password reset for a Driver, Operator, Fleet Manager or Admin by e-mailing a code. |
| **Used by** | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` |
| **Postman** | 01 - Shared Authentication › Password recovery › Forgot password - request reset code |

Starts a password reset for a Driver, Operator, Fleet Manager or Admin (`X-Auth-Portal` required). The answer is **identical** whether or not an account exists, so it cannot be used to discover accounts: `data.result.resetSessionId` is always present, but a code is only e-mailed when an eligible account exists. Codes last 5 minutes.

**Next:** call *Reset password* with the code the user received.

**Request body**

```json
{
  "email": "user@example.com"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password reset code sent successfully",
  "data": {
    "result": {
      "resetSessionId": "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
      "channel": "EMAIL",
      "maskedTarget": "u***@example.com",
      "expiresIn": 300,
      "maxAttempts": 5,
      "message": "If an account exists with this email, an OTP has been sent. Please check your email."
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `AUTH_PORTAL_REQUIRED` | `X-Auth-Portal` header missing (or `customer`: `AUTH_PORTAL_NO_PASSWORD`). |
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown / hourly code quota / auth rate limiter (counted for every address). |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Always show the neutral message ("If an account exists, a code was sent") and keep `resetSessionId` for the next step.

Related Documentation: API Error Handling.

### Reset password - set a new password with the code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/reset-password` |
| **Purpose** | Sets a new password with the reset code. |
| **Used by** | Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` |
| **Postman** | 01 - Shared Authentication › Password recovery › Reset password - set a new password with the code |

Finishes the reset with the `resetSessionId` and the received code. A successful reset ends **every** session of the account (all devices must sign in again). The session only works for the portal family that started it.

**Request body**

```json
{
  "resetSessionId": "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  "otp": "123456",
  "password": "N3w!Passw0rd#2"
}
```

- `password` follows the same policy as sign-up.

**Success response** - `200`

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid or expired reset session, or wrong code (`meta.attemptsRemaining`). |
| 429 | `RATE_LIMIT_EXCEEDED` | Five wrong codes end the session; also the reset rate limiter. |
| 422 | `VALIDATION_ERROR` | Weak password or malformed `resetSessionId`. |

**Side effects**

- Ends every session of the account on every device.

**Frontend integration notes (recommendations)**

- Send the same `X-Auth-Portal` as in the first step, then send the user to sign-in.

Related Documentation: API Error Handling.

### Refresh access token (cookie)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/refresh` |
| **Purpose** | Gets a new access token and rotates the refresh cookie. |
| **Used by** | All panels |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › Refresh access token (cookie) |

**Cookie dependent.** Exchanges the HttpOnly `rt_<portal>` refresh cookie for a new access token and **rotates** the cookie. Send an **empty body** and let the browser attach the cookie. The refresh cookie is only sent to `/api/v1/auth/*`.

`X-Auth-Portal: `portal`` selects the cookie when several portals were signed in. Without the header exactly one portal cookie must exist (else `400 AMBIGUOUS_PORTAL`).

The refresh token is never in the JSON for web clients. (`/auth/refresh-token` is the older name of the same endpoint.)

**Request body**

```json
{}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": {
    "tokens": {
      "accessToken": "<jwt, 15 minutes>",
      "expiresIn": 900
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | No / invalid / expired refresh token, session logged out or revoked, token reuse detected, or account/role/membership changed ("Your access has changed"). |
| 400 | `AMBIGUOUS_PORTAL` | Several portal cookies exist and `X-Auth-Portal` was not sent. |
| 403 | `FORBIDDEN` | Account suspended / deactivated. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 60 refreshes per 5 minutes per IP. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Make the call single-flight (see Recommended client behaviour) and send credentials (cookies) with it.

Related Documentation: API Error Handling.

### Logout (current session)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/logout` |
| **Purpose** | Ends the current session on this device. |
| **Used by** | All panels |
| **Authentication** | Optional access token (also uses the refresh cookie) |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` (optional); `Content-Type: application/json`; `X-Auth-Portal: driver, operator or admin` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › Logout (current session) |

**Cookie dependent.** Ends the current session: the refresh token is revoked, the access token is blacklisted and the portal cookie is cleared. Authentication is optional, so a client whose access token has expired can still log out with the cookie alone. Always answers `200`.

**Request body**

```json
{}
```

- Optional fields: `refreshToken` (native apps), `fcmToken`, `clearFcmToken` (boolean) to detach the push token.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged out successfully",
  "data": {
    "message": "Successfully logged out"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `AMBIGUOUS_PORTAL` | Several portal cookies exist and `X-Auth-Portal` was not sent. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Frontend integration notes (recommendations)**

- Call it on sign-out even when the access token has expired. Always clear the in-memory state afterwards.

Related Documentation: API Error Handling.

### Logout from all devices

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/logout-all` |
| **Purpose** | Ends every session of the account. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › Logout from all devices |

Revokes **every** session of the signed-in account (all devices) and clears the push token.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Signed out of all devices",
  "data": {
    "message": "Signed out of all devices"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 429 | `RATE_LIMIT_EXCEEDED` | 10 per 15 minutes per account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Frontend integration notes (recommendations)**

- Send the user to sign-in afterwards.

Related Documentation: API Error Handling.

### List my active sessions

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/auth/sessions` |
| **Purpose** | Lists the devices where the account is signed in, for a "Where you are signed in" screen. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › List my active sessions |

Lists the signed-in account's live sessions. Tokens are never returned. `isCurrent` marks the session of the access token used.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Sessions retrieved successfully",
  "data": {
    "sessions": [
      {
        "id": "5d4c3b2a-1f0e-4d9c-8b7a-6e5f4d3c2b1a",
        "isCurrent": true,
        "userAgent": "Mozilla/5.0 ...",
        "ipAddress": "203.0.113.7",
        "rememberMe": false,
        "createdAt": "2026-12-03T08:00:00.000Z",
        "expiresAt": "2026-12-04T08:00:00.000Z"
      }
    ]
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Frontend integration notes (recommendations)**

- Mark the row with `isCurrent: true` as "This device".

Related Documentation: API Error Handling.

### Revoke one of my sessions

| Field | Description |
|---|---|
| **Method** | `DELETE` |
| **Endpoint** | `/api/v1/auth/sessions/:sessionId` |
| **Purpose** | Signs the account out of one device. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | `sessionId` - a session id from *List my active sessions*. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › Revoke one of my sessions |

Revokes one of your own sessions by id (from *List my active sessions*). A session that belongs to someone else answers exactly like one that does not exist (`404`). Revoking the **current** session is a logout and also clears its cookie.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Session revoked successfully",
  "data": {
    "message": "Session revoked"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Unknown session, someone else's session, or already revoked. |
| 422 | `VALIDATION_ERROR` | `sessionId` is not a UUID. |
| 429 | `RATE_LIMIT_EXCEEDED` | 10 per 15 minutes per account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Frontend integration notes (recommendations)**

- Revoking the current session is a logout: clear the local state in that case.

Related Documentation: API Error Handling.

### Change password

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/change-password` |
| **Purpose** | Changes the password of the signed-in account. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 01 - Shared Authentication › Access token and sessions › Change password |

Changes the password of a signed-in account that has one (not Customers). **Every session ends**, including this one: sign in again with the new password.

**Request body**

```json
{
  "currentPassword": "Str0ng!Passw0rd",
  "newPassword": "N3w!Passw0rd#2"
}
```

- `newPassword` must differ from the current one and follow the password policy.

**Success response** - `200`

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

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Current password is incorrect (or no valid access token). |
| 400 | `BAD_REQUEST` | New password equals the current one. |
| 400 | `NO_PASSWORD` | The account has no password (a Customer or a social-only account). |
| 409 | `CONFLICT` | The password was changed by another request at the same time. |
| 422 | `VALIDATION_ERROR` | New password violates the policy. |
| 429 | `RATE_LIMIT_EXCEEDED` | 10 per 15 minutes per account. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Side effects**

- Ends all sessions, including this one.

**Frontend integration notes (recommendations)**

- After success, send the user to sign-in.

Related Documentation: API Error Handling.
