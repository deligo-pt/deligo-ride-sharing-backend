# Shared Reference: Headers, Tokens, Responses and Errors

Read this once. Every portal guide links here instead of repeating the same rules.

## 1. Base URL and connectivity

| Item | Value |
|---|---|
| API base | `/api/v1` |
| Local API | `http://localhost:3000/api/v1` |
| Health check | `GET /health/live`: the server runs. `GET /health/ready`: it can serve, else 503 `SERVICE_NOT_READY`. Both outside `/api/v1`, no sign-in |
| API root | `GET /api/v1` |
| Default port | `3000`, controlled by `PORT` |
| Browser origins | Must exactly match an entry in the backend's `CORS_ORIGIN`. A blocked origin fails as a CORS/network error. |

All paths in this guide are written as full paths, for example `/api/v1/auth/login`.

## 2. Content types and request rules

| Rule | Detail |
|---|---|
| JSON requests | `Content-Type: application/json` |
| Auth routes | Accept **only** JSON with a body. Any other content type returns `415 UNSUPPORTED_MEDIA_TYPE`. |
| File uploads | `multipart/form-data` |
| Dates and times | ISO 8601 UTC with a `Z`, for example `2031-12-31T00:00:00Z`. An offset such as `+01:00` is rejected by validation. |
| Ids | Treat every id as an opaque string. |
| Unknown body fields | Most schemas strip them; `.strict()` schemas reject them with `422`. Never send the whole profile object back to a partial-update route. |
| Cookies in browsers | Send `credentials: 'include'` (fetch) or `withCredentials: true` (axios) on auth requests. |

## 3. Headers

| Header | When | Notes |
|---|---|---|
| `Authorization: Bearer <accessToken>` | Every protected request | Missing, expired or revoked token is `401 UNAUTHORIZED`. |
| `Content-Type: application/json` | Every JSON body | Required. |
| `X-Auth-Portal: customer \| driver \| operator \| admin` | `POST /api/v1/auth/login`, `/auth/forgot-password`, `/auth/reset-password` | Required on these shared password routes. Also send it on refresh/logout when the browser may hold more than one portal cookie. |
| `X-Client-Platform: mobile` | Native apps | `mobile`, `android` or `ios` makes the response include `data.tokens.refreshToken`. `X-Platform` is accepted as an alias. |
| `X-Step-Up-Token: <stepUpToken>` | Admin panel, sensitive actions | From `POST /api/v1/auth/step-up`. See [Admin step-up](01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up). |
| `X-Operator-Id: <operatorId>` | Fleet Managers of more than one Operator, on Operator routes | Names the Operator you are acting for. Get the ids from [`GET /fleet-manager/memberships`](05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#listing-your-operators). |
| `Idempotency-Key: <unique value>` | Endpoints that document it | Repeating a request with the same key does not repeat the action. |
| `X-Request-Id`, `X-Correlation-Id` | Optional | For tracing: 8 to 128 letters, digits, `.`, `_`, `:` or `-`; anything else is replaced. Use a new request id per call and one correlation id per user action. Both are also returned on responses. |
| `includeRefreshToken: true` | Native apps, body fallback | Used only when no platform header is present. Prefer the header. |

These are the only cross-origin request headers the API allows: `Content-Type`, `Authorization`,
`X-Client-Platform`, `X-Platform`, `X-Auth-Portal`, `X-Request-Id`, `X-Correlation-Id`,
`X-Operator-Id`, `X-Step-Up-Token`, `Idempotency-Key`, `traceparent`. Browser code can read the response headers
`X-Request-Id`, `X-Correlation-Id` and `Idempotent-Replay`.

## 4. Portal and cookie matrix

| Portal | Roles | `X-Auth-Portal` | Browser refresh cookie | Cookie path |
|---|---|---|---|---|
| Customer app | `CUSTOMER` | `customer` | `rt_customer` | `/api/v1/auth` |
| Driver app | `DRIVER` | `driver` | `rt_driver` | `/api/v1/auth` |
| Operator panel | `TVDE_OPERATOR`, `FLEET_MANAGER` | `operator` | `rt_operator` | `/api/v1/auth` |
| Admin panel | `ADMIN`, `SUPER_ADMIN` | `admin` | `rt_admin` | `/api/v1/auth` |

Cookie properties:

| Property | Value |
|---|---|
| `HttpOnly` | Yes |
| `Path` | `/api/v1/auth` |
| `SameSite` | `Lax` by default; server setting `SAMESITE_COOKIE` |
| `Secure` | On in production, and whenever `SAMESITE_COOKIE=none` |
| `Max-Age` | 1 day, or 30 days with `rememberMe: true`. `rt_admin`: 8 hours, and `rememberMe` is ignored |

A browser can hold cookies for several portals on the same host. If more than one portal cookie is
present and the request does not name the portal, refresh answers `400 AMBIGUOUS_PORTAL`.

## 5. Tokens

| Token | Lifetime | Where it lives |
|---|---|---|
| Access token | 15 minutes (`expiresIn: 900`) | Keep in memory. |
| Refresh token | 1 day, or 30 days with `rememberMe: true` | Browser: HttpOnly `rt_<portal>` cookie. Native: `data.tokens.refreshToken`. |

Administrators (`ADMIN`, `SUPER_ADMIN`) are stricter: sign-in needs a second factor
([two-step sign-in](01-authentication-and-sessions/admin-authentication-and-invitations.md#1-sign-in)),
and the session ends after 15 minutes without a request or 8 hours after sign-in, whichever comes
first (server defaults).

Rules:

- A refresh token works **once**. Every refresh rotates it and creates a new session id.
- Reusing an old refresh token is treated as theft. The server revokes **all** sessions for that
  account, on every device.
- In browsers, never read the refresh cookie from JavaScript; it is `HttpOnly`. Call refresh with
  `credentials: 'include'` and an empty body.
- On mobile, send both `X-Client-Platform: mobile` **and** `{ "refreshToken": "..." }`.
  - Token in the body but not detected as mobile: the old token is consumed and no new refresh
    token is returned.
  - No token in the body: the new refresh token is returned only as a cookie, even with the mobile
    header.
- If both a body token and a cookie are present, the body token is used.

## 6. Response envelope

Success:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {},
  "meta": {}
}
```

`meta` is present only on paginated list responses.

Error:

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [
    { "path": "email", "message": "Invalid email address" }
  ],
  "requestId": "5f0c1c7e-3a53-4f0e-9d0b-0b6a3f6f9a11"
}
```

Rules:

- Branch on `statusCode` and `code`, not on `message`.
- `errorSources` is always an array. A non-field error has one entry with `path: ""`, unless the
  server sends named values: then each entry has the name in `path` and the value, as a string, in
  `message` (for example `{ "path": "available", "message": "12.50" }`).
- Wrong OTP errors add `meta.attemptsRemaining`.
- `requestId` equals the `X-Request-Id` header. Show it next to "Something went wrong" and send it with a
  support request: it finds the entry in the server log.
- A development server adds `stack`. Never depend on it.

## 7. Pagination

Pagination is **not** the same everywhere. Use the shape belonging to the endpoint.

| Endpoint family | Shape |
|---|---|
| `/driver-registrations`, `/driver-documents`, `/kyc/pending`, `/driver-documents/records/pending` | `meta: { page, limit, total, totalPages, totalPage }` |
| `/users` | `meta: { page, limit, total, totalPage }` |
| `/associations`, `/operator/associations`, `/operator/assignments`, `/admin/assignments`, `/admin/driver-eligibility`, `/operator/driver-eligibility` | `meta: { page, limit, total, totalPage }` |
| `/referrals/me/list`, `/wallet/me/transactions`, `/admin/referrals` | `meta: { page, limit, total, totalPage }` |
| `/notifications` | `data.pagination: { page, limit, total, totalPages }` |
| `/drivers/me/history` | `data.pagination: { total, page, limit, totalPages, hasNextPage, hasPrevPage }` |

Default page is `1`. Maximum `limit` is `100` unless the endpoint says otherwise. Driver document
lists default to `50`; most other lists default to `20`.

## 8. Common error codes

| Status | `code` | Meaning and handling |
|---|---|---|
| `400` | `BAD_REQUEST` | A business rule refused the request. Show `message`. |
| `400` | `INVALID_JSON` | Body is not valid JSON. |
| `400` | `OTP_FLOW_MISMATCH` | The code belongs to another flow. Request a new code from the right flow. |
| `400` | `AUTH_PORTAL_REQUIRED` | `X-Auth-Portal` is missing on `/auth/login`, `/auth/forgot-password` or `/auth/reset-password`. |
| `400` | `AUTH_PORTAL_NO_PASSWORD` | `customer` was sent to a password route. Customers use OTP/social sign-in. |
| `400` | `AMBIGUOUS_PORTAL` | Several portal cookies are present and `X-Auth-Portal` is missing. |
| `400` | `NO_PASSWORD` | `change-password` on a passwordless account. |
| `401` | `UNAUTHORIZED` | Missing, expired, invalid or revoked access token; wrong password; invalid refresh token. Refresh once and retry, or sign in. |
| `401` | `INVALID_TOKEN` / `TOKEN_EXPIRED` | JWT parsing failure. Sign in again. |
| `401` | `AUTH_MFA_INVALID` | Admin two-step sign-in or step-up: wrong or already used code. Ask again; do not refresh. |
| `403` | See [403 codes](#403-codes) | Signed in, but not allowed. Do not refresh. |
| `400` | `RBAC_OPERATOR_SCOPE_REQUIRED`, `RBAC_OPERATOR_SCOPE_CONFLICT` | Send one Operator id (`X-Operator-Id`). |
| `404` | `NOT_FOUND` | Unknown id, someone else's resource, expired OTP/reset session, or unknown URL. |
| `409` | `CONFLICT` | Duplicate, or the current state does not allow the action. Reload and show `message`. |
| `422` | `RIDE_CASH_NOT_SUPPORTED` | The platform is prepaid only. Offer card or wallet. |
| `409` | `RIDE_PAYMENT_REQUIRED` | The ride is not paid, so it cannot be assigned or started. |
| `409` | `PAYMENT_RIDE_NOT_PAYABLE` | The ride ended without a trip. Do not retry the payment; book again. |
| `409` | `REFERRAL_NOT_VOIDABLE`, `REFERRAL_CODE_TAKEN` | Referral program conflicts. See [16 — Referrals and wallet](16-referrals-and-wallet/README.md#6-errors-specific-to-this-folder). |
| `413` | `FILE_TOO_LARGE`, `PAYLOAD_TOO_LARGE` | File or body over the limit. |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | Non-JSON body on an auth route. |
| `422` | `VALIDATION_ERROR` | Map `errorSources[].path` to form fields. |
| `429` | `RATE_LIMIT_EXCEEDED` | Rate limited. Use `Retry-After` when present. OTP cooldown and wrong-code limits do not send it. |
| `500` | `INTERNAL_SERVER_ERROR` | Generic server failure. Offer retry. |
| `500` | `EMAIL_DELIVERY_FAILED` | Admin invitation email could not be delivered. |
| `502` | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | The code could not be sent. Retry later. |
| `503` | `PROVIDER_UNAVAILABLE` | An external service (for example Google sign-in) does not answer. Nothing was done. Offer another way or retry later. |
| `503` | `SERVICE_NOT_READY` | Only from the health check: the server starts, stops or misses a dependency. |
| `503` | `RATE_LIMIT_UNAVAILABLE` | Rate-limit storage unavailable. Retry later. |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private document storage is not configured or unavailable. |

Wrong OTP example:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Invalid verification code",
  "code": "BAD_REQUEST",
  "errorSources": [{ "path": "", "message": "Invalid verification code" }],
  "meta": { "attemptsRemaining": 4 }
}
```

When the last attempt is used, the status becomes `429` and `meta.attemptsRemaining` is `0`.

### 403 codes

A `403` never means "refresh the token". Branch on `code`:

| `code` | When | What the client does |
|---|---|---|
| `RBAC_ROLE_FORBIDDEN` | Your role cannot use this route, or the role was revoked | Hide the screen |
| `RBAC_PERMISSION_DENIED` | An `ADMIN` without the required `admin:*` permission, or a Fleet Manager without the required permission for this Operator | Hide or disable the action |
| `RBAC_MEMBERSHIP_INACTIVE` | A Fleet Manager with no `ACTIVE` membership of the Operator (none at all, or not of the one named) | Reload [memberships](05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#listing-your-operators) |
| `RBAC_OPERATOR_INACTIVE` | The Operator must be `APPROVED` for this action and is not | Show the Operator's status |
| `RBAC_RESOURCE_FORBIDDEN` | A `TVDE_OPERATOR` named another Operator | Remove the id; use your own |
| `AUTH_ACCOUNT_PENDING_VERIFICATION` | A Driver or Operator still `PENDING_VERIFICATION` used a route outside verification | Return to the onboarding screens |
| `AUTH_STEP_UP_REQUIRED` | Admin action needs step-up | Call `POST /auth/step-up`, retry once |
| `AUTH_STEP_UP_INVALID` | The step-up token is expired, for another scope or another session | Get a new one, retry once |
| `PAYMENT_ACCESS_DENIED` | A Driver, Operator or Fleet Manager requested a Payment outside their own Ride/Operator scope or without Fleet Manager permission | Hide/disable the payment summary; see [Payment Management](19-payment-management/README.md) |
| `EARNING_POLICY_ADMIN_APPROVAL_REQUIRED` | An Operator owner activated or deactivated an earning policy while the platform pays Drivers | Hide activate/deactivate; an Admin does it. See [Driver earnings](21-driver-earnings-and-payouts/README.md#earning-policies) |
| `FORBIDDEN` | Sign-in or refresh by a suspended, deactivated or deleted account, and other business refusals | Show `message`. After a refused refresh, sign out |

Modules also return their own `403` codes, such as `DRIVER_ACCOUNT_SUSPENDED`, `CUSTOMER_NOT_ACTIVE`
or `MEMBER_SUSPENDED_BY_ADMIN`; each module guide lists them. Treat an unknown `403` code as "not
allowed".

A suspended, deactivated or deleted account that sends a still-unexpired access token to a protected
route gets `401 UNAUTHORIZED` ("This account is not active..."), not `403`. The one exception is
[ride cancel for a suspended Customer](09-rides-and-dispatch/customer-app-booking-and-fares.md#suspended-customers).

## 9. OTP and password rules

| Rule | Value |
|---|---|
| Code format | 6 digits |
| Code lifetime | 5 minutes |
| Sign-up/OTP session lifetime | 15 minutes |
| Resend cooldown | 60 seconds |
| Maximum resends | 3 per session |
| Codes per email/phone | 5 per hour, shared across sign-in, sign-up, resend, password reset and contact verification |
| Wrong code attempts | 5 per session; the 5th ends the session |
| Password length | 8–72 characters |
| Password complexity | At least one uppercase, one lowercase, one number and one special character |

### OTP autofill

Use this input for every code field. It gives a numeric keyboard and lets iOS and Android suggest the
code:

```html
<input type="text" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" />
```

A **texted** code can also fill itself in. The server adds a last line to the SMS when it is
configured to:

| Server setting | Enables | Last line of the SMS |
|---|---|---|
| neither | the keyboard suggestion only | none |
| `SMS_ANDROID_APP_HASH` | Android SMS Retriever API | `FA+9qCX9VSu` |
| `SMS_WEB_OTP_DOMAIN` | WebOTP (web), iOS domain-bound codes | `@app.example.com #123456` |
| both | all of the above | `@app.example.com #123456 FA+9qCX9VSu` |

```text
Your Deligo verification code is: 123456. Valid for 5 minutes.

@app.example.com #123456 FA+9qCX9VSu
```

- Tell the backend team your Android app's 11-character hash and your web app's host name. The hash
  differs per app and signing key, and only **one** can be configured.
- Android: start the SMS Retriever **before** requesting the code.
- Web: WebOTP needs the page on the configured host over HTTPS:
  `navigator.credentials.get({ otp: { transport: ['sms'] }, signal })`.
- Read the code from the message by pattern, not by position: the sentence differs by flow and
  language, and may be shortened to fit Android's 140-byte limit.
- Email codes do not use this format.

## 10. Rate limits

| Where | Limit |
|---|---|
| Whole API | 120 requests per minute per IP |
| Sign-in, sign-up, OTP and recovery routes | Per 15 minutes: 20 per IP per route/flow; 10 per IP and account identifier; 100 per account identifier globally |
| Refresh | 60 per 5 minutes per IP |
| Change password, logout-all, revoke session | 10 per 15 minutes per account; 30 per 15 minutes per IP |
| Contact verification | Per 15 minutes: 10 per account, 20 per IP per route |
| Password reset verification | Per 15 minutes: 10 per session, 20 per IP, 10 per IP+contact, 100 per contact globally |
| `POST /api/v1/upload` | 30 per minute per account |
| Driver document upload/submit | 30 per minute per account |
| Driver document download links | 60 per minute per account |

Request-limit responses include `Retry-After` in seconds. OTP cooldown, hourly quota, resend-limit
and wrong-code `429`s do **not** include it; use your own 60-second timer.

## 11. Public versus private files

### `POST /api/v1/upload`

Requires `Authorization: Bearer <accessToken>`. This is stricter than the older, archived shared
reference, which called the route public.

`multipart/form-data` with:

| Field | Value |
|---|---|
| `file` | One file, JPEG/PNG/WEBP/PDF, maximum 10 MB |
| `folder` | `avatars`, `kyc-documents`, `fleet-documents`, `vehicle-photos`, `vehicle-documents`, `support-attachments`, `association-contracts`; default `general` |

`POST /api/v1/upload/multiple` takes up to 10 files in `files` and the same optional `folder`.

`201` response:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File uploaded successfully",
  "data": {
    "key": "avatars/1795943575000-3f6c1d2e-8b4a-4c1f-9a7d-2e5b8c9d0a1f.jpg",
    "url": "https://files.example.com/avatars/1795943575000-3f6c1d2e-8b4a-4c1f-9a7d-2e5b8c9d0a1f.jpg",
    "originalName": "me.jpg",
    "mimetype": "image/jpeg",
    "size": 48213
  }
}
```

These files are public to anyone who has the URL. Do not use this route for a Driver's identity
documents; use the private Driver document endpoints.

### Private Driver documents

`GET /api/v1/driver-documents/files/:fileId/download-url` returns:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Download link created",
  "data": {
    "url": "https://private-storage.example.com/...",
    "expiresAt": "2026-12-10T12:02:00.000Z"
  }
}
```

Rules:

- The link lasts 120 seconds by default. Request it when the user opens the file.
- Open it exactly as returned. Do not add your `Authorization` header and do not change the host or
  query string.
- Images open inline; PDFs download.
- Do not store, log or share the link.
- Admin requests for links are audited.
- `files[].storage` is `PRIVATE` or `LEGACY`. For `LEGACY`, open `legacyUrl`; asking for a private
  link returns `409 LEGACY_FILE`.
- Older endpoints return `private-document:<fileId>` in a `...Url` field. Strip the prefix and call
  the download-url route with that id.

## 12. Local test accounts

`npm run seed:dev` creates these on a local database. Passwords are printed by the seed.

| E-mail | Role / state |
|---|---|
| `superadmin@deligo.test` | `SUPER_ADMIN` |
| `admin@deligo.test` | `ADMIN` |
| `operator.approved@deligo.test` | Approved `TVDE_OPERATOR` |
| `fleet.pending@deligo.test` | Operator under review |
| `fleet.manager@deligo.test` | `FLEET_MANAGER`, full permissions |
| `fleet.limited@deligo.test` | `FLEET_MANAGER`, read-only permissions |
| `driver.ready@deligo.test` | Approved Driver, associated, vehicle assigned |
| `driver.free@deligo.test` | Approved Driver, unassociated |
| `driver.pending@deligo.test` | Driver with KYC under review |
| `customer@deligo.test` | Customer, code `123456` |

With `NODE_ENV=development`, any `@deligo.test` email and any `+35191000000X` phone uses `123456`
and sends no real message. Never run an internet-reachable server in development mode.

## 13. Reference codes

Customers, Drivers and TVDE Operators have a short code to read out to support. `id` values stay UUIDs: send those to
the API, never a reference code.

| Role | Format | Field |
|---|---|---|
| Customer | `C-3F8A1C0B` | `customerReference` |
| Driver | `D-9B2E07AF` | `driverReference` |
| TVDE Operator | `TO-6C1A9F3E` | `operatorReference` |

The signed-in `user` object (sign-in and code verification responses) and `GET /profile/me` carry the
account's own code as `referenceCode`. It is `null` for every other role. Admin user lists carry
`referenceCode` too.
