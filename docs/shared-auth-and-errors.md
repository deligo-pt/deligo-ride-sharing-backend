# Shared Reference: Headers, Tokens, Responses and Errors

Common rules for every app. The panel guides link here instead of repeating them.

## Base URL

| Item | Value |
|---|---|
| API | `<server>/api/v1`. Local default: `http://localhost:3000/api/v1` |
| Health check | `<server>/health` (outside `/api/v1`) |
| Default port | `3000` (`PORT`). The Postman environment ships with `5000`: change one of the two |

## Request rules

- JSON in and out. `/auth/*` accepts **only** `application/json` (`415` otherwise). File uploads use `multipart/form-data`.
- Dates and times are ISO 8601 UTC. Requests accept only the `Z` form: `2031-12-31T00:00:00Z`. An offset such as `+01:00` is `422`.
- Treat every id as an opaque string.
- Browser origins must be listed in the backend's `CORS_ORIGIN`. A blocked origin gets a `500` without CORS headers, which looks like a network error.

## Headers

| Header | When |
|---|---|
| `Authorization: Bearer <accessToken>` | Every signed-in request |
| `Content-Type: application/json` | Every request with a JSON body |
| `X-Auth-Portal: driver \| operator \| admin` | **Required** on `/auth/login`, `/auth/forgot-password` and `/auth/reset-password`. Also send it on refresh and logout from a browser |
| `X-Client-Platform: mobile` (or `android`, `ios`) | Native apps, so that the refresh token comes back in the JSON body |

These, plus `X-Platform`, are the only headers CORS allows.

| Panel | Roles | `X-Auth-Portal` | Refresh cookie |
|---|---|---|---|
| Customer app | `CUSTOMER` | `customer` (no password routes) | `rt_customer` |
| Driver app | `DRIVER` | `driver` | `rt_driver` |
| Operator panel | `TVDE_OPERATOR`, `FLEET_MANAGER` | `operator` | `rt_operator` |
| Admin panel | `ADMIN`, `SUPER_ADMIN` | `admin` | `rt_admin` |

| `400` code | Cause |
|---|---|
| `AUTH_PORTAL_REQUIRED` | A password route was called without the header |
| `AUTH_PORTAL_NO_PASSWORD` | `customer` was sent to a password route |
| `AMBIGUOUS_PORTAL` | The browser holds refresh cookies of several portals and the header is missing |

An unknown value is `400 BAD_REQUEST` ("Unknown portal").

## Tokens and sessions

| Token | Lifetime | Where |
|---|---|---|
| Access token | 15 minutes (`expiresIn: 900`) | Keep in memory |
| Refresh token | 1 day, or 30 days with `rememberMe: true` | Browser: HttpOnly cookie `rt_<portal>`, path `/api/v1/auth`. Native: `data.tokens.refreshToken` |

- **Browser:** call `/auth/*` with credentials (`fetch` `credentials: 'include'`, axios `withCredentials: true`). The refresh token is never in the JSON.
- **Native:** send `X-Client-Platform: mobile` (or `"includeRefreshToken": true` in the body) and store the token in secure storage.
- **A refresh token works once.** Run only one refresh at a time and save the new token first. Reusing an old one signs the account out **on every device**.

| Method and path | Body | Notes |
|---|---|---|
| `POST /auth/refresh` | `{}` (cookie) or `{ "refreshToken": "..." }` | `/auth/refresh-token` is the same route. Returns `data.tokens` |
| `POST /auth/logout` | `{}` or `{ "refreshToken": "...", "fcmToken": "..." }` | Send the **latest** refresh token. `clearFcmToken: false` keeps the push token |
| `POST /auth/logout-all` | none | Every device |
| `GET /auth/sessions` | | `data.sessions[]`: `id`, `userAgent`, `ipAddress`, `rememberMe`, `createdAt`, `expiresAt`, `isCurrent` |
| `DELETE /auth/sessions/:sessionId` | | `404` if it is not yours |
| `POST /auth/change-password` | `{ "currentPassword", "newPassword" }` | Signs out everywhere. `401` wrong current password, `400 NO_PASSWORD` for passwordless accounts |

**Password rules:** 8 to 72 characters with an uppercase letter, a lowercase letter, a number and a special character.

**One-time codes:** 6 digits, valid 5 minutes. A sign-up session lasts 15 minutes with at most 3 resends. 60-second cooldown, 5 codes per hour per address, 5 wrong tries per session.

## Response envelope

Success:

```json
{ "success": true, "statusCode": 200, "message": "...", "data": {}, "meta": {} }
```

Error:

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [{ "path": "email", "message": "Invalid email address" }]
}
```

- Branch on `code` and the status, not on `message`.
- `errorSources` is always an array. An error that is not about one field has `path: ""`.
- Wrong-code errors add `meta.attemptsRemaining`.
- A development server adds `stack`. Never depend on it.

**Pagination** is not the same everywhere:

| Where | Shape |
|---|---|
| Driver registrations, driver documents, `/kyc/pending` | `meta: { page, limit, total, totalPages, totalPage }` |
| `/users` | `meta: { page, limit, total, totalPage }` |
| `/notifications` | `data.pagination: { page, limit, total, totalPages }` |

## Common error codes

| Status | `code` | Meaning and handling |
|---|---|---|
| 400 | `BAD_REQUEST` | A business rule refused it. Show `message` |
| 400 | `INVALID_JSON` | The body is not valid JSON |
| 400 | `OTP_FLOW_MISMATCH` | The code belongs to another flow. Request a new one |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked token, wrong password. Refresh once and retry, otherwise sign in |
| 403 | `FORBIDDEN` | Wrong role or portal, suspended or deactivated account. Do not refresh |
| 404 | `NOT_FOUND` | Unknown id, someone else's resource, expired code session, or unknown URL ("Route not found") |
| 409 | `CONFLICT` | Duplicate, or the current state does not allow it. Reload and show `message` |
| 413 | `FILE_TOO_LARGE`, `PAYLOAD_TOO_LARGE` | Over 10 MB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Not JSON on an auth route |
| 422 | `VALIDATION_ERROR` | Map `errorSources[].path` to form fields |
| 429 | `RATE_LIMIT_EXCEEDED` | See below |
| 500 | `INTERNAL_SERVER_ERROR` | Generic message, offer retry |
| 502 | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | The code could not be sent |
| 503 | `RATE_LIMIT_UNAVAILABLE` | Temporary. Retry later |

## Rate limits

| Where | Limit |
|---|---|
| Whole API | 120 per minute per IP |
| Sign-in, sign-up, code and recovery routes | Per 15 minutes: 20 per IP per flow, 10 per IP and account |
| Refresh | 60 per 5 minutes per IP |
| Change password, logout-all, revoke session | 10 per 15 minutes per account |
| `POST /upload` | 30 per minute |
| Driver document upload and submit (shared) | 30 per minute |
| Driver document download links | 60 per minute |

Request limits send `Retry-After`. Code cooldown, hourly quota, resend and wrong-code `429`s do not: use your own timer.

## Public file upload: `POST /upload`

`multipart/form-data`: field `file`, plus `folder` (`avatars`, `kyc-documents`, `fleet-documents`, `vehicle-photos`, `vehicle-documents`, `support-attachments`, default `general`). `POST /upload/multiple` takes up to 10 files in `files`. JPEG, PNG, WEBP or PDF, at most 10 MB each.

`201`: `data` is `{ key, url, originalName, mimetype, size }`. You then send `url` to the endpoint that needs it.

**These files are public to anyone who has the URL.** Drivers' identity documents use the private upload instead ([driver guide](driver-app-registration.md#5-documents)).

Errors: `400 NO_FILE`, `NO_FILES`, `INVALID_FILE_TYPE`; `413 FILE_TOO_LARGE`; `422` unknown folder.

## Notifications

Approval results arrive as notifications.

| Method and path | Notes |
|---|---|
| `PATCH /users/fcm-token` | `{ "fcmToken": "..." }`, for push |
| `GET /notifications?page=&limit=&unread=true` | `data.notifications[]`, `data.pagination`, `data.unreadCount` |
| `PATCH /notifications/:id/read`, `PATCH /notifications/read-all` | |

A connected Socket.IO client also receives a `notification` event.

## Local test accounts

`npm run seed:dev` (local database only) creates these. Passwords are printed by the seed and defined in `prisma/seed.dev.ts`.

| E-mail | State |
|---|---|
| `superadmin@deligo.test` | `SUPER_ADMIN` |
| `driver.ready@deligo.test` | Approved Driver with Operator and vehicle |
| `driver.pending@deligo.test` | Driver with KYC under review |
| `operator.approved@deligo.test` | Approved Operator |
| `fleet.pending@deligo.test` | Operator under review (not a Fleet Manager) |
| `customer@deligo.test` | Customer (code `123456`) |

With `NODE_ENV=development`, any `@deligo.test` e-mail (and the `+35191000000X` phone numbers) uses the fixed code `123456` for customer sign-in, Driver/Operator sign-up and contact verification, and no real message is sent. Other addresses get a random code; with no mail credentials it is printed in the server log.
