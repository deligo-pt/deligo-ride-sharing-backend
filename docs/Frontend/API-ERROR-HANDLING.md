# API Error Handling

## Navigation

- 1. The error format
- 2. Status codes and `code` values
- 3. Validation errors (422), 4. Authentication errors (401), 5. Authorization errors (403)
- 6. Rate-limit errors (429), 7. Not-found errors (404), 8. File upload errors
- 9. Network and server errors, 10. Recommended pattern

Related Documentation: Getting Started, Authentication and Roles, Known Backend Behaviours, Driver and KYC (eligibility reason codes), File Upload.

All errors share one JSON shape, produced by the backend's global error handler. Success responses are described in the API Request Conventions (see Getting Started).

## 1. The error format

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [
    { "path": "email", "message": "Invalid email address" },
    { "path": "password", "message": "Password must contain at least one number" }
  ]
}
```

| Field | Meaning |
|---|---|
| `success` | Always `false`. |
| `statusCode` | Same as the HTTP status. |
| `message` | English, human readable. Fine for logs and developer tools; translate by `code` for end users. |
| `code` | Stable machine-readable identifier. **Switch on this**, not on `message`. |
| `errorSources[]` | `{ path, message }`. Field errors (`path` = the field, e.g. `documents.0.documentType`); otherwise one entry with an empty `path` repeating `message`. For `DRIVER_NOT_ELIGIBLE`, `path` is the eligibility reason code. |
| `meta` | Only on some errors. `meta.attemptsRemaining` on code verification (`0` when the session ended). |
| `stack` | Development servers only. Never rely on it. |

## 2. Status codes and `code` values

| Status | `code` | Typical cause | Recommended handling |
|---|---|---|---|
| 400 | `BAD_REQUEST` | Business rule refused the request (wrong/expired code, invalid status transition, already done). | Show `message`. For codes, show `meta.attemptsRemaining`. |
| 400 | `AUTH_PORTAL_REQUIRED`, `AUTH_PORTAL_NO_PASSWORD`, `AMBIGUOUS_PORTAL` | Missing / wrong `X-Auth-Portal`. | Programming error: fix the client. |
| 400 | `ESTIMATED_FARE_MISMATCH` | `POST /rides/request`: there is no cached estimate for the `vehicleType` (or it expired after 5 minutes), or the fare, the promo code or the zone surcharges differ from the cached estimate. | Call `POST /rides/estimate` again for the chosen vehicle type and retry the request. |
| 400 | `NO_PASSWORD` | `POST /auth/change-password` on an account that has no password (a Customer, or a social-only account). | Do not offer change password to these accounts; they sign in with a code or a social account. |
| 400 | `OTP_FLOW_MISMATCH` | A verification code was issued for another flow than the one it is used in. | Request a new code from the same sign-in or sign-up flow. |
| 400 | `PROFILE_UPDATE_FAILED` | `PATCH /profile/me` called by a role other than `CUSTOMER` or `DRIVER`. | Programming error: only call it for those roles. |
| 400 | `NO_FILE`, `NO_FILES`, `INVALID_FILE_TYPE` | Upload problems. | Tell the user to pick a JPEG, PNG, WEBP or PDF. |
| 400 | `DATABASE_VALIDATION_ERROR`, `FOREIGN_KEY_CONSTRAINT`, `INVALID_RELATION` | Data the database cannot accept. Example: `GET /vehicles?status=...` with a value that is not a vehicle review status. The status query is validated as a string, but it is not checked against the allowed enum values. Invalid values reach Prisma and produce the database validation error. | Treat as a bug unless the `message` is actionable. |
| 401 | `UNAUTHORIZED` | No/invalid/expired token, revoked session, wrong password, account no longer usable. | Refresh once and retry; if that fails, sign in. |
| 401 | `INVALID_TOKEN`, `TOKEN_EXPIRED`, `TOKEN_NOT_ACTIVE` | Rare. The error handler can produce them, but the access-token check converts token errors into `UNAUTHORIZED` ("Invalid or expired token"), so clients normally see `UNAUTHORIZED` instead. | Treat like `UNAUTHORIZED`. |
| 403 | `FORBIDDEN` | Role not allowed, wrong portal, suspended / deactivated / inactive account, ownership rule. | Do **not** refresh; show "not allowed" or the `message`. |
| 403 | `DRIVER_NOT_ELIGIBLE` | The driver cannot take rides; `errorSources[].path` = reason codes. | Show each reason (Eligibility reason codes (see Driver and KYC)). |
| 404 | `NOT_FOUND` | Unknown id; **someone else's resource on some endpoints** (`GET /rides/:id`, notifications, sessions: indistinguishable from a missing one); unknown route (`message: "Route not found"`). | Show "not found"; check the URL. |
| 404 | `PROFILE_NOT_FOUND` | The account has no profile. | Sign the user out. |
| 409 | `CONFLICT` | Duplicate (e-mail, plate, NIF), or an active ride already exists. | Show `message`. |
| 400 | `INVALID_JSON` | The request body is not valid JSON (any endpoint). | Programming error: fix the client. The message is fixed ("Request body is not valid JSON"); it never repeats the body. |
| 413 | `FILE_TOO_LARGE` | File over 10 MB. | Tell the user the limit. |
| 413 | `PAYLOAD_TOO_LARGE` | The JSON / form body is larger than 10 MB. | Programming error (uploads go through `POST /upload`). |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Auth endpoint called without `application/json`, **or** a body with an unsupported charset (anything but UTF-8) or `Content-Encoding`. | Programming error. |
| 422 | `VALIDATION_ERROR` | Body / query / path failed validation. | Map `errorSources[].path` to form fields. |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many requests, code request or resend too fast, too many wrong codes. | Disable the action. Use the `Retry-After` header (seconds) when it is present; some `429` responses have none (see section 6). |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected server error. Also returned, without CORS headers, for a request from an origin that is not allowed by `CORS_ORIGIN`. | Generic "something went wrong"; offer retry; log the request. For a browser app, check the origin (see 9. Network and server errors). |
| 500 | `PRICING_RULE_NOT_FOUND` | A fare estimate for a vehicle type that has no pricing rule. | Generic "something went wrong"; this is a backend configuration problem. |
| 500 | `EMAIL_DELIVERY_FAILED` | Administrator invitation e-mail could not be sent. A failure reported by the mail provider is returned **only in production**; in other environments it is logged and the request succeeds. | Offer retry. |
| 502 | `OTP_EMAIL_DELIVERY_FAILED` | The sign-in or sign-up code could not be e-mailed. | Offer retry later. |
| 502 | `SMS_DELIVERY_FAILED` | `POST /notifications/test-sms`: the SMS provider did not accept the message, or is not configured. | Admin tool only. Show `message`. |
| 503 | `RATE_LIMIT_UNAVAILABLE` | The rate-limit store is down (security routes fail closed). | Retry later. |

## 3. Validation errors (422)

Produced when a request body, query string or path parameter fails its schema. `errorSources` lists **every** failing field:

```json
{ "success": false, "statusCode": 422, "message": "Validation failed", "code": "VALIDATION_ERROR",
  "errorSources": [{ "path": "documents", "message": "All 5 documents are required. Missing: TAX_ID" }] }
```

Handling: split `path` on `.` to find the field (arrays use the index: `documents.0.documentType`); an empty/unknown path becomes a form-level message. Mirror the server rules client-side where cheap (password policy, 6-digit codes, ranges), but always display server errors.

## 4. Authentication errors (401)

- Missing/expired/revoked access token: refresh once (`POST /auth/refresh`), retry the original request once; if refresh gives `401`, clear client state and show sign-in.
- Wrong credentials on login: `401 UNAUTHORIZED` "Invalid credentials" (never says whether the e-mail exists).
- "Your access has changed. Please sign in again." means the role or membership changed: sign in again.
- `401` on `/auth/refresh` = the session is over. Do not loop.

## 5. Authorization errors (403)

The user **is** signed in but may not do this. Do not refresh or retry. Typical messages: "Access denied. Required roles: ...", "This account is not authorized to sign in to this app.", "Your account has been suspended. Please contact customer support.", "You do not have permission to perform this action". Account-state messages are listed in 8. Account status restrictions (see Authentication and Roles).

## 6. Rate-limit errors (429)

Status `429`, `code: RATE_LIMIT_EXCEEDED`. The request-rate limits in the table below (the middleware) add header `Retry-After: <seconds>`, and every response they handle also carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.

**Not every `429` has `Retry-After`.** The code-sending limits are enforced by the verification-code service, not by that middleware, so their `429` responses carry **no** `Retry-After` header: the code request cooldown (the message has no seconds, so count a fixed 60 seconds), the hourly code quota, the code resend cooldown (the message says "Please wait N seconds..."), the resend limit, and five wrong codes. Details and wording: Code lifetimes and limits (see Authentication and Roles). Limits you will meet:

| Where | Limit |
|---|---|
| Whole API | 120 requests / minute / IP |
| Auth routes (login, code requests, ...) | per IP and per account within 15 minutes; the error `message` says "Too many attempts. Please try again in a few minutes." |
| Code request and resend (no `Retry-After`) | 60-second cooldown, 5 codes / hour per contact; at most 3 resends per session |
| Wrong codes (no `Retry-After`) | 5 tries per code, then the session ends (`meta.attemptsRemaining: 0`) |
| Refresh | 60 / 5 minutes / IP |
| Change password, logout-all, revoke session | 10 / 15 minutes / account |
| Ride estimate and request | 10 / minute |
| Upload | 30 / minute |

## 7. Not-found errors (404)

On **some** endpoints a resource that exists but belongs to someone else answers exactly like one that does not exist: reading a ride (`GET /rides/:id`), a notification (`PATCH /notifications/:id/read`) or a session (`DELETE /auth/sessions/:sessionId`). Do not try to distinguish those.

Other endpoints answer **`403 FORBIDDEN`** for someone else's resource instead: cancelling or sharing a ride ("You are not a participant in this ride."), SOS on a ride that is not yours, updating the status of a ride you do not drive, writing to a ticket that is not yours. The full ride table is in Ride ownership: which status you get (see Ride Management). An unknown URL answers `404` with `message: "Route not found"`.

## 8. File upload errors

| Status | `code` | Meaning |
|---|---|---|
| 400 | `NO_FILE` / `NO_FILES` | The `file` / `files` field is missing. |
| 400 | `INVALID_FILE_TYPE` | Only JPEG, PNG, WEBP and PDF. |
| 413 | `FILE_TOO_LARGE` | Over 10 MB per file. |
| 400 | other multer codes | e.g. too many files (max 10) or an unexpected field name; use `message`. |
| 422 | `VALIDATION_ERROR` | Unknown `folder`, **or** (in a later business request) a URL that is not from the right upload folder. |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 30 uploads per minute. |

Check type and size in the browser before uploading.

## 9. Network and server errors

- **No response** (offline, DNS, CORS failure, timeout): there is no JSON. Show "Check your connection", offer retry. A browser CORS error appears as a network error: check that the app origin is allowed by the backend and that you send only the allowed headers. A request from a disallowed origin currently receives `500 INTERNAL_SERVER_ERROR` **without** CORS headers, so the browser hides the JSON body and may show it as a CORS or network error. This also applies to the preflight request.
- **5xx**: show a generic message; do not show `message`/`stack`. Retry **idempotent** requests (GET) with backoff; for POST/PATCH ask the user.
- **Non-JSON responses**: `GET /analytics/export` returns CSV on success; proxies may return HTML on 502/504. Read `Content-Type` before parsing.

## 10. Recommended pattern

```ts
type ApiError = { success: false; statusCode: number; message: string; code: string;
                  errorSources: { path: string; message: string }[]; meta?: { attemptsRemaining?: number } };

let refreshing: Promise<string> | null = null;           // single-flight refresh
async function refreshAccessToken(): Promise<string> {
  refreshing ??= fetch(`${API}/auth/refresh`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Auth-Portal': PORTAL },
    body: '{}',
  }).then(async (r) => {
    if (!r.ok) throw new Error('session-ended');
    return (await r.json()).data.tokens.accessToken as string;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

async function api<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init, credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init.headers },
  });
  if (res.status === 401 && !retried && !path.startsWith('/auth/')) {
    token = await refreshAccessToken();                  // throws -> go to sign-in
    return api<T>(path, init, true);
  }
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw Object.assign(new Error(body?.message ?? res.statusText), { status: res.status, ...body });
  return body as T;
}
```

Then map errors centrally: `422` -> field errors, `429` -> countdown, `403` -> "not allowed", `>=500` or network -> generic retry message.
