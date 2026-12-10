# Customer App: Authentication

For the customer web and mobile developers. All paths start with `/api/v1`. Shared headers, cookies
and error rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

Customers have **no password**. They sign in with one of:

| Method | Proof |
|---|---|
| Phone OTP | A 6-digit code sent by SMS to a Portuguese number |
| Email OTP | A 6-digit code sent by email |
| Google | A Google ID token from the Google SDK |
| Facebook | A Facebook user access token from the Facebook SDK |
| Apple | An Apple identity token from Sign in with Apple |

There is no separate customer sign-up. The first successful sign-in creates the account, customer
profile and wallet. A later sign-in finds the existing account.

## 1. OTP sign-in / sign-up

```text
POST /auth/customer/request-otp
        -> customer receives a code
        -> POST /auth/customer/verify-otp
        -> optional POST /auth/customer/resend-otp
```

### 1.1 `POST /api/v1/auth/customer/request-otp`

Send exactly one of `email` or `contactNumber`. `referralCode` is optional: a generated code (`DLBY2A34`) or a custom code an Admin assigned (`DELIGO2026`); see [16 — Referrals and wallet](../16-referrals-and-wallet/README.md#5-referral-codes).

```json
{ "email": "ana@example.com" }
```

```json
{ "contactNumber": "912 345 678", "referralCode": "DLABC234" }
```

Rules:

- Email is trimmed and lowercased.
- A Portuguese phone in local or international form is converted to `+351912345678`.
- Non-Portuguese numbers are `422`.
- A code is sent for an existing account or a new one. The response does not say which.
- For an email that belongs to a Driver, Operator, Fleet Manager or Admin, this step still succeeds.
  The `403` arrives at verify.
- An invalid referral code is `400` and sends nothing; it does not start the cooldown. The code is checked on every request, for a new and an existing account alike, so the answer never reveals whether the contact has an account. It is trimmed and upper-cased; the codes of suspended, deleted and admin accounts are invalid.
- The request is rate limited and starts a 60-second cooldown.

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

`channel` is `EMAIL` or `PHONE`. A masked phone looks like `+35***78`.

### 1.2 `POST /api/v1/auth/customer/verify-otp`

Send the `authSessionId`, the `otp`, and the **same** email or phone as step 1.

```json
{
  "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
  "email": "ana@example.com",
  "otp": "482913"
}
```

For SMS:

```json
{
  "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
  "contactNumber": "+351912345678",
  "otp": "482913"
}
```

New account: `201`, `isNewUser: true`.

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Account created and verified successfully",
  "data": {
    "user": {
      "id": "976f6d81-8081-4fb1-8af0-64b31a342400",
      "email": "ana@example.com",
      "phone": null,
      "firstName": null,
      "lastName": null,
      "role": "CUSTOMER",
      "status": "ACTIVE",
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
    },
    "isNewUser": true
  }
}
```

Existing customer: `200`, message `Logged in successfully`, `isNewUser: false`.

Web clients receive `data.tokens` with only `accessToken` and `expiresIn`; the refresh token is set
as the `rt_customer` cookie. Native clients send `X-Client-Platform: mobile` and receive
`data.tokens.refreshToken`.

New OTP accounts have no name. When `isNewUser` is `true`, ask for the name and save it through
`PATCH /api/v1/profile/me` or the Driver registration flow if the user is a Driver. The customer
profile guide is [here](../02-registration-and-approval/customer-authentication-profile-and-contact-verification.md).

### 1.3 `POST /api/v1/auth/customer/resend-otp`

```json
{ "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d" }
```

You may also send the same `email` or `contactNumber`; it must match the session.

`200` returns the same shape as request-otp. The `authSessionId` stays the same; the previous code
stops working. Disable the resend button for 60 seconds.

| Result | Meaning |
|---|---|
| `429 Please wait N seconds before requesting a new OTP` | Cooldown |
| `429 Maximum OTP resend limit reached for this session. Please restart registration.` | All 3 resends used |
| `429 Too many OTP requests. Please try again after an hour.` | Hourly quota |
| `404 Signup session expired or not found. Please restart signup.` | Session gone |
| `502` | The previous code is also invalid and the attempt counts as a resend |

### 1.4 Verify errors

A wrong code returns `400` with `meta.attemptsRemaining`:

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

| Status | `message` / `code` | What to do |
|---|---|---|
| `400` | `Invalid verification code` | Retry; show `meta.attemptsRemaining` |
| `400` | `Email does not match the verification session` or `Phone number does not match...` | Send the same contact as step 1 |
| `400` | `Verification code has expired. Please request a new one.` | Restart at request-otp |
| `400` | `Verification session already used.` | Disable double taps; restart if needed |
| `400` | `OTP_FLOW_MISMATCH` | The session belongs to another flow; use a customer session |
| `403` | `This account is not registered as a customer.` or inactive account | Show the message |
| `404` | `Verification session expired or not found. Please request a new OTP.` | Restart at request-otp |
| `409` | Email/phone already used for a new account | Offer another sign-in method or support |
| `429` | `Too many invalid attempts. Session terminated for security.` | 5 wrong tries; restart |

After a correct code, the session is consumed even if the request then fails with `403` or `409`.

## 2. Social sign-in

Get the provider token in the app, then send it to the API.

| Provider | Endpoint | Body |
|---|---|---|
| Google | `POST /api/v1/auth/google` | `{ "idToken": "<Google ID token>" }` |
| Facebook | `POST /api/v1/auth/facebook` | `{ "accessToken": "<Facebook user access token>" }` |
| Apple | `POST /api/v1/auth/apple` | `{ "idToken": "<Apple identity token>", "user": { "firstName": "Ana", "lastName": "Silva" } }` |

Apple gives the name only on the first authorization. Send it then or it is lost.

Optional fields for all three:

| Field | Default | Notes |
|---|---|---|
| `rememberMe` | `true` | `true` = 30-day session; `false` = 1 day |
| `referralCode` | none | Used only when a new account is created. A generated or a custom code, any letter case. Invalid value is `400`. |
| `preferredLanguage` | `"EN"` | Uppercase `"EN"` or `"PT"` only. Used only for a new account. |
| `includeRefreshToken` | none | Native fallback; prefer the header |

`200` response:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in with Google successfully",
  "data": {
    "user": {
      "id": "ccf8b682-5178-4986-9d38-684f39a8e047",
      "email": "ana@example.com",
      "phone": null,
      "firstName": "Ana",
      "lastName": "Silva",
      "role": "CUSTOMER",
      "status": "ACTIVE",
      "profilePicture": null,
      "preferredLanguage": "PT",
      "referralCode": "DLZF6QWE",
      "isEmailVerified": true,
      "isPhoneVerified": false,
      "createdAt": "2026-11-29T09:12:55.774Z"
    },
    "tokens": {
      "accessToken": "<accessToken>",
      "refreshToken": "<refreshToken>",
      "expiresIn": 900
    }
  }
}
```

Social login always returns `200` and has **no `isNewUser` field**. If you need onboarding, check for
missing profile details.

### Which emails count as verified

| Provider | Verified? |
|---|---|
| Google | Yes. An unverified Google email is rejected with `401`. |
| Apple | Only if Apple's token says the email is verified. |
| Facebook | Never. |

### Account linking order

1. This social account is already linked: sign in to that account.
2. Verified email matches a customer account: link this social login to it.
3. Verified email matches a Driver/Operator/Fleet Manager/Admin: `403`.
4. Unverified email already used by any account: `409` with the message
   `An account with this email already exists. Sign in with an email code, Google or Apple instead.`
5. No match, or no email: create a new customer.

Suspended or deactivated accounts get `403`.

### First proof of email ownership

If an account's email was never verified, the first email OTP or verified Google/Apple login:
removes older linked sign-in methods, signs out all older sessions, removes the push token, and
removes the phone number. Do not assume an old social link or phone still exists.

## 3. Web versus mobile

| Topic | Web | Mobile |
|---|---|---|
| Platform header | Do not send `X-Client-Platform` | Send `X-Client-Platform: mobile` |
| Cookies | `credentials: 'include'` on auth calls | Not needed |
| Refresh token location | `rt_customer` HttpOnly cookie | `data.tokens.refreshToken` |
| Refresh body | `{}` | `{ "refreshToken": "..." }` |
| Logout body | `{}` | `{ "refreshToken": "...", "fcmToken": "..." }` |
| Access token storage | Memory; refresh after page reload | Memory or secure storage |

If a browser may hold cookies from several portals, send `X-Auth-Portal: customer` on refresh and
logout.

## 4. Local testing

When `NODE_ENV=development`:

- any `@deligo.test` email uses `123456`;
- any `+35191000000X` phone uses `123456`;
- no real email or SMS is sent.

`customer@deligo.test` and `+351910000002` sign in to the seeded customer. `+351910000001` and
`driver.ready@deligo.test` belong to a Driver, so customer verify returns `403`.

## 5. Errors

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `400` | `BAD_REQUEST` | Wrong/expired code, contact mismatch, used session, invalid referral code, Facebook not configured | Show message; retry or restart the flow |
| `400` | `OTP_FLOW_MISMATCH` | Session from another flow | Request a customer code |
| `401` | `UNAUTHORIZED` | Bad social token, revoked session | Restart provider sign-in or sign in again |
| `403` | `FORBIDDEN` | Non-customer account, suspended/deactivated | Do not retry; show message and support |
| `404` | `NOT_FOUND` | OTP session expired or used | Request a new code |
| `409` | `CONFLICT` | Email/phone already used, social email belongs to an existing account | Offer another method |
| `422` | `VALIDATION_ERROR` | Missing/bad field, non-Portuguese phone, lowercase social `preferredLanguage` | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Cooldown, quota, too many wrong codes | Wait; restart if the session ended |
| `502` | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | Provider failure | Show retry message |
