# Auth Error Reference

Every auth error comes from the global error handler. Use the HTTP status and `code` first; several
conditions share `BAD_REQUEST` or `CONFLICT`, so `message` tells you which one happened.

## 1. Response shape

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [
    { "path": "password", "message": "Password must contain at least one uppercase letter" }
  ]
}
```

Wrong OTP errors add `meta.attemptsRemaining`.

## 2. Portal and routing errors

| Status | `code` | Exact trigger | Frontend action |
|---|---|---|---|
| `400` | `AUTH_PORTAL_REQUIRED` | `/auth/login`, `/auth/forgot-password` or `/auth/reset-password` without `X-Auth-Portal` | Send the header |
| `400` | `AUTH_PORTAL_NO_PASSWORD` | `customer` sent to a password route | Customers use OTP/social |
| `400` | `AMBIGUOUS_PORTAL` | Several portal refresh cookies and no header | Send `X-Auth-Portal` |
| `400` | `BAD_REQUEST` `Unknown portal` | Header value not `customer`, `driver`, `operator` or `admin` | Fix the value |
| `403` | `FORBIDDEN` `This account is not authorized to sign in to this app.` | Wrong role for the route/portal, or Fleet Manager without an active membership | Show message; do not refresh |
| `403` | `FORBIDDEN` `This verification session belongs to a different app.` | Shared `/auth/verify-otp` portal hint does not match the session | Use the right portal |

## 3. OTP errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `400` | `BAD_REQUEST` `Invalid verification code` | Wrong code; includes `meta.attemptsRemaining` | Retry; show attempts left |
| `400` | `BAD_REQUEST` `Email does not match the verification session` | Verify sent a different email | Send the same contact |
| `400` | `BAD_REQUEST` `Phone number does not match the verification session` | Verify sent a different phone | Send the same contact |
| `400` | `BAD_REQUEST` `Verification code has expired. Please request a new one.` | 5-minute code expired | Restart flow |
| `400` | `BAD_REQUEST` `Verification session already used.` | Double submit or reused code | Disable double taps; restart if needed |
| `400` | `OTP_FLOW_MISMATCH` | Session from another flow | Request a code from this flow |
| `404` | `NOT_FOUND` `Verification session expired or not found. Please request a new OTP.` | Missing/expired customer session | Restart request-otp |
| `404` | `NOT_FOUND` `Signup session expired or not found. Please restart signup.` | Missing/expired Driver/Operator signup session | Restart signup |
| `429` | `RATE_LIMIT_EXCEEDED` `Please wait before requesting another verification code.` | 60-second cooldown | Disable send button; use own timer |
| `429` | `RATE_LIMIT_EXCEEDED` `Too many OTP requests. Please try again after an hour.` | 5 codes per hour | Wait |
| `429` | `RATE_LIMIT_EXCEEDED` `Please wait N seconds before requesting a new OTP` | Resend cooldown | Wait N seconds |
| `429` | `RATE_LIMIT_EXCEEDED` `Maximum OTP resend limit reached for this session...` | 3 resends used | Restart signup/sign-in |
| `429` | `RATE_LIMIT_EXCEEDED` `Too many invalid attempts. Session terminated for security.` | 5 wrong tries; `attemptsRemaining: 0` | Restart flow |
| `429` | `RATE_LIMIT_EXCEEDED` `Too many invalid attempts. Password reset session terminated.` | 5 wrong reset codes | Request a new code |
| `502` | `OTP_EMAIL_DELIVERY_FAILED` | Email provider failed | Show retry; no session is kept on initial request |
| `502` | `SMS_DELIVERY_FAILED` | SMS provider failed | Show retry |

Wrong OTP example with attempts left:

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

## 4. Password sign-in errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `401` | `UNAUTHORIZED` `Invalid credentials` | Unknown email, wrong password, social-only account | Show generic invalid credentials |
| `403` | `FORBIDDEN` `This account is not authorized to sign in to this app.` | Role not allowed on this route | Use the correct portal |
| `403` | `Your account has been suspended. Please contact customer support.` | `SUSPENDED` | Show message; offer support |
| `403` | `Your account has been deactivated.` | `DEACTIVATED` | Show message |
| `403` | `Your account is not active yet. Please complete verification first.` | `PENDING_VERIFICATION` on a role that may not sign in | Complete onboarding/verification |
| `422` | `VALIDATION_ERROR` | Missing email/password, invalid email, invalid body | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Login limiter | Wait |

A Driver or Operator in `PENDING_VERIFICATION` **is** allowed to sign in to finish onboarding.
A Customer, Admin or Fleet Manager in that state is not.

## 5. Social sign-in errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `401` | `UNAUTHORIZED` `Invalid Google ID token: ...` | Bad/expired Google token or unverified Google email | Restart Google sign-in |
| `401` | `UNAUTHORIZED` `Facebook token verification failed: ...` | Bad Facebook token or wrong app | Restart Facebook sign-in |
| `401` | `UNAUTHORIZED` `Invalid Apple ID token: ...` | Bad/expired Apple token | Restart Apple sign-in |
| `400` | `BAD_REQUEST` `Facebook authentication is not configured on the server` | Server has no Facebook credentials | Hide Facebook or contact backend |
| `403` | `FORBIDDEN` `Social login is not allowed for this account.` | Email belongs to a non-customer | Use the correct portal |
| `403` | `FORBIDDEN` suspended/deactivated message | Account blocked | Show message; sign out |
| `409` | `CONFLICT` `An account with this email already exists. Sign in with an email code, Google or Apple instead.` | Unverified social email already used | Show message and alternatives |

## 6. Refresh and session errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `400` | `AMBIGUOUS_PORTAL` | Several portal cookies, no header | Send `X-Auth-Portal` |
| `401` | `Refresh token is required` | No body token and no cookie | Check credentials/cookie settings |
| `401` | `Invalid refresh token` | Unknown token or wrong portal | Sign in again |
| `401` | `Refresh token has expired. Please sign in again.` | Expired session | Sign in again |
| `401` | `Session revoked due to detected token reuse security violation` | Old token reused | Clear tokens; sign in |
| `401` | `Session revoked due to concurrent token reuse` | Two refreshes raced | Clear tokens; sign in |
| `401` | `This session was logged out. Please sign in again.` | Logged out | Sign in |
| `401` | `Session has been revoked. Please sign in again.` | Revoked | Sign in |
| `403` | Account blocked message | Suspended/deactivated | Sign out |
| `404` | `NOT_FOUND` | Session id not owned | Refresh list |
| `422` | `VALIDATION_ERROR` | Bad session UUID | Fix id |

## 7. Password recovery and change errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `400` | `Invalid or expired password reset session` | Bad/used/wrong-family reset session | Request a new code |
| `400` | `Password reset account is no longer available` | Account changed role/status | Request a new code or support |
| `400` | `NO_PASSWORD` | Passwordless account | Use OTP/social |
| `400` | `The new password must be different from the current one` | Change-password | Choose another |
| `401` | `Current password is incorrect` | Change-password | Re-enter |
| `422` | `VALIDATION_ERROR` | Weak password/missing field | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Reset/change limiter | Wait |

## 8. Admin invitation errors

| Status | `code` / message | Cause | Frontend action |
|---|---|---|---|
| `403` | `RBAC_PERMISSION_DENIED` | An `ADMIN` tried to invite (only a `SUPER_ADMIN` may) | Hide the invite action |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Invite without a valid step-up token | Ask for a code, retry |
| `409` | `CONFLICT` `A user with this email address already exists` | Email taken | Use another email |
| `500` | `EMAIL_DELIVERY_FAILED` | Invite email failed | Retry later |
| `400` | `Invalid or expired invitation link` | Set-password token bad/used/expired | Ask for a new invite |
| `400` | `Admin user account not found or has been deleted` | Account deleted | Contact support |
| `422` | `VALIDATION_ERROR` | Missing fields/weak password | Map fields |

Admin two-step sign-in, MFA and step-up errors are listed in
[Sign-in and MFA errors](admin-authentication-and-invitations.md#sign-in-and-mfa-errors).

## 9. Generic HTTP errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `INVALID_JSON` | Malformed JSON body |
| `413` | `PAYLOAD_TOO_LARGE` | JSON body over 10 MB |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | Non-JSON body on an auth route |
| `422` | `VALIDATION_ERROR` | Zod validation failure |
| `429` | `RATE_LIMIT_EXCEEDED` | Rate limit |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server error |
| `503` | `RATE_LIMIT_UNAVAILABLE` | Rate-limit storage unavailable |

## 10. Rate-limit timers

| Area | Limit |
|---|---|
| Auth routes | 20 per IP per route/flow per 15 minutes |
| Same IP + account identifier | 10 per 15 minutes |
| Same identifier globally | 100 per 15 minutes |
| Refresh | 60 per 5 minutes per IP |
| Session/password security routes | 10 per 15 minutes per account; 30 per IP |
| Contact verification | 10 per account; 20 per IP; per 15 minutes |
| Password reset verification | 10 per session; 20 per IP; 10 per IP+contact; 100 per contact; per 15 minutes |

Use `Retry-After` for request limits. Do not depend on it for OTP cooldown, hourly quota, resend limit
or wrong-code `429`s.
