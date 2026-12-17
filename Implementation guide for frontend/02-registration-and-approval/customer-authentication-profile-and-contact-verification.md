# Customer App: Authentication, Profile and Contact Verification

For the customer web and mobile developers. All paths start with `/api/v1`. Shared headers, cookies
and errors are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

Customers have no password. The first successful OTP or social sign-in creates the account, customer
profile and wallet. This guide covers that sign-in, the profile screen and adding a missing email or
phone.

## 1. Customer sign-in methods

| Method | How it proves ownership |
|---|---|
| Phone OTP | 6-digit SMS code to a Portuguese number |
| Email OTP | 6-digit email code |
| Google | Google ID token from the Google SDK |
| Facebook | Facebook user access token from the Facebook SDK |
| Apple | Apple identity token from Sign in with Apple |

## 2. OTP sign-in / sign-up

```text
request-otp -> customer receives code -> verify-otp
                         -> resend-otp if needed
```

### 2.1 `POST /api/v1/auth/customer/request-otp`

Send exactly one of `email` or `contactNumber`. `referralCode` is optional (a generated or a custom code; see [16 — Referrals and wallet](../16-referrals-and-wallet/README.md#5-referral-codes)).

```json
{ "email": "ana@example.com" }
```

```json
{ "contactNumber": "912 345 678", "referralCode": "DLABC234" }
```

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

Rules:

- Email is trimmed and lowercased.
- Portuguese phone numbers are normalized to `+351912345678`; other countries are `422`.
- The response does not reveal whether the account is new.
- An email belonging to a Driver, Operator, Fleet Manager or Admin still gets a code here, but
  verify returns `403`.
- For a new account, an invalid referral code is `400` and sends nothing. For an existing account the
  referral code is ignored.
- A phone number finds an existing account only if it is **verified** on that account. If it is
  unverified, verifying creates a new account and releases the unverified number from the old one.
- A 60-second cooldown starts after a successful send.

### 2.2 `POST /api/v1/auth/customer/verify-otp`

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

Web clients receive only `accessToken` in JSON; the refresh token is the `rt_customer` cookie.
Native clients send `X-Client-Platform: mobile` to receive `data.tokens.refreshToken`.

> The `user` object here uses `profilePicture` and uppercase `preferredLanguage: "EN" | "PT"`.
> `GET /profile/me` uses `avatar` and lowercase `"en" | "pt"`. They are different view models.

### 2.3 `POST /api/v1/auth/customer/resend-otp`

```json
{ "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d" }
```

The same email/phone may be sent; it must match. The session id stays the same. The old code stops
working. Disable resend for 60 seconds. Maximum 3 resends.

| Result | Meaning |
|---|---|
| `429 Please wait N seconds...` | Cooldown |
| `429 Maximum OTP resend limit reached...` | Restart at request-otp |
| `429 Too many OTP requests...` | Hourly quota |
| `404 Signup session expired...` | Restart at request-otp |
| `502` | Previous code is also invalid; wait 60 seconds and retry |

### 2.4 Verify errors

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

| Status | Message / code | What to do |
|---|---|---|
| `400` | `Invalid verification code` | Retry; show attempts left |
| `400` | `Email does not match the verification session` | Send the same contact |
| `400` | `Verification code has expired...` | Restart request-otp |
| `400` | `Verification session already used.` | Disable double taps |
| `400` | `OTP_FLOW_MISMATCH` | Use a customer session |
| `403` | Not a customer / inactive | Show message |
| `404` | Session expired/not found | Restart request-otp |
| `409` | Contact already used | Offer another method |
| `429` | Too many invalid attempts | Restart; 5 tries used |

After a correct code, the session is consumed even if the request then fails with `403` or `409`.

## 3. Social sign-in

| Provider | Endpoint | Body |
|---|---|---|
| Google | `POST /api/v1/auth/google` | `{ "idToken": "<Google ID token>" }` |
| Facebook | `POST /api/v1/auth/facebook` | `{ "accessToken": "<Facebook user access token>" }` |
| Apple | `POST /api/v1/auth/apple` | `{ "idToken": "<Apple identity token>", "user": { "firstName": "Ana", "lastName": "Silva" } }` |

Apple provides the name only on the first authorization.

Optional fields for all three:

| Field | Default | Notes |
|---|---|---|
| `rememberMe` | `true` | 30-day session; `false` gives 1 day |
| `referralCode` | none | Only used for a new account; invalid is `400` |
| `preferredLanguage` | `"EN"` | Uppercase `"EN"` or `"PT"` only |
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

Social login always returns `200` and has **no `isNewUser` field**. Check missing profile details to
decide whether to show onboarding.

### Verified email rules

| Provider | Email verified? |
|---|---|
| Google | Yes; an unverified Google email is `401` |
| Apple | Only when Apple's token says verified |
| Facebook | Never |

### Account linking

1. Social account already linked: sign in to that account.
2. Verified email matches a customer: link this social login.
3. Verified email matches a Driver/Operator/Fleet Manager/Admin: `403`.
4. Unverified email already used by any account: `409`
   `An account with this email already exists. Sign in with an email code, Google or Apple instead.`
5. No match or no email: create a new customer.

Suspended or deactivated accounts get `403`.

### First proof of email ownership

When an account's email was never verified, the first email OTP or verified Google/Apple login
removes older social links, signs out older sessions, removes the push token and removes the phone
number. Do not assume an old social link or phone remains.

## 4. Profile

### 4.1 `GET /api/v1/profile/me`

Requires a Bearer token. Works for any signed-in role; the `profile` object depends on the role.

`200` for a customer:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "6f8ad65e-9006-45b5-b333-aa79272adf38",
    "email": "ana@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": null,
    "lastName": null,
    "role": "CUSTOMER",
    "countryCode": null,
    "avatar": null,
    "preferredLanguage": "en",
    "profile": {
      "totalRides": 0,
      "averageRating": 5,
      "homeAddress": null,
      "workAddress": null,
      "emergencyContactNumber": null
    }
  }
}
```

`avatar` is the user's profile picture URL. `preferredLanguage` is lowercase in this view.

### 4.2 `PATCH /api/v1/profile/me`

For a customer. Send only the fields that changed.

```json
{
  "firstName": "Maria",
  "lastName": "Costa",
  "countryCode": "PT",
  "preferredLanguage": "pt",
  "homeAddress": {
    "formattedAddress": "Rua Augusta 1, Lisboa",
    "latitude": 38.7101,
    "longitude": -9.1366,
    "locality": "Lisboa",
    "postalCode": "1100-048",
    "countryCode": "PT"
  }
}
```

| Field | Rule |
|---|---|
| `firstName`, `lastName` | Text, at least 1 character |
| `avatar` | URL from `POST /api/v1/upload` with `folder=avatars` |
| `countryCode` | ISO 3166-1 alpha-2, for example `PT`; any letter case |
| `preferredLanguage` | `en` or `pt`, any letter case |
| `homeAddress`, `workAddress` | A place object, `null` or `""`: see below |
| `emergencyContactNumber` | Text (a phone number); `""` removes it |
| `phone` | **Cannot be edited here.** Sending it, even as `null`, returns `422`. |
| `email` | Not editable here; unknown fields are silently dropped. |

Do **not** send `null` for any other field. Do not send the whole profile object back.

`homeAddress` and `workAddress` take a **place with coordinates**, not free text:

| Place field | Rule |
|---|---|
| `formattedAddress` | Required, 1 to 300 characters |
| `latitude`, `longitude` | Required numbers |
| `locality` | Optional, up to 100 characters, or `null` |
| `postalCode` | Optional, `NNNN-NNN`, or `null` |
| `countryCode` | Optional, only `PT` |
| `placeReference` | Optional, up to 255 characters, or `null` |
| `additionalInfo` | Optional, up to 200 characters, or `null` |

Other keys inside the place are `422`. Send `null` or `""` to remove the saved address. A plain string
is accepted only when it equals the address already saved (nothing changes); any other string is
`400 PROFILE_ADDRESS_COORDINATES_REQUIRED`. A place outside the supported region can be
`422 CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION`. The response still returns each address as a string
(the formatted address).

`200` returns the full profile in the same shape as `GET`.

### 4.3 Upload an avatar

1. `POST /api/v1/upload` as `multipart/form-data` with `file` and `folder=avatars`. Requires the
   Bearer token. JPEG/PNG/WEBP (PDF is accepted by the upload API but is not a usable avatar).
2. `201` returns `data.url`.
3. `PATCH /api/v1/profile/me` with `{ "avatar": "<data.url>" }`.

## 5. Add or verify a missing email or phone

This is customer-only. It lets a customer add an unverified contact and later sign in with it.

| Profile flag | UI |
|---|---|
| `isEmailVerified: false` | "Add email" or "Verify email" |
| `isPhoneVerified: false` | "Add phone" or "Verify phone" |
| Flag `true` | No add/change button |

A verified contact cannot be replaced through this flow, even by sending the same value again. There
is no self-service way to change a verified contact.

### 5.1 `POST /api/v1/profile/me/contact/request-otp`

`type` is uppercase `"EMAIL"` or `"PHONE"`. Send only the matching field.

```json
{ "type": "EMAIL", "email": "ana@example.com" }
```

```json
{ "type": "PHONE", "phone": "912 345 678" }
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
    "channel": "PHONE",
    "maskedTarget": "+35***78",
    "expiresIn": 300
  }
}
```

The email/SMS uses the customer's `preferredLanguage` and says it is a contact verification. Nothing
is saved yet.

There is **no resend endpoint** for contact codes. Call request-otp again after 60 seconds and use the
**new** `authSessionId`. `/auth/customer/resend-otp` does not work for contact sessions.

Disable the send button for 60 seconds. A request during cooldown returns `429` and sends nothing. It
does not count toward the 5-per-hour contact limit, but general request limits still apply.

### 5.2 `POST /api/v1/profile/me/contact/verify-otp`

```json
{
  "authSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
  "otp": "482913"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Contact verified successfully",
  "data": {
    "id": "6f8ad65e-9006-45b5-b333-aa79272adf38",
    "email": "ana@example.com",
    "phone": "+351912345678",
    "isEmailVerified": true,
    "isPhoneVerified": true,
    "firstName": "Maria",
    "lastName": "Costa",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "pt",
    "profile": {
      "totalRides": 0,
      "averageRating": 5,
      "homeAddress": "Rua Augusta 1, Lisboa",
      "workAddress": null,
      "emergencyContactNumber": null
    }
  }
}
```

The customer stays signed in; no new tokens are needed. Replace the cached profile with `data`.

### 5.3 Contact errors

| Status | Cause | What to do |
|---|---|---|
| `400` | Wrong/expired/used code, `OTP_FLOW_MISMATCH` | Wrong code has `attemptsRemaining`; otherwise request a new code |
| `403` | Not a customer | Hide the feature |
| `404` | Session expired/ended or belongs to another account | Request a new code |
| `409` `Verified contact cannot be replaced directly` | A verified contact of this type exists | Reload profile; hide add button |
| `409` `This email address is already in use by another account` (or phone) | Contact taken | Ask for another or support |
| `429` `Too many invalid attempts...` | 5th wrong code | Request a new code; later tries return `404` |
| `429` other | Cooldown/send limit | Wait |
| `502` | Email/SMS could not be sent | Retry; the try still counts toward the account hourly limit |

A contact code expires after 5 minutes. A `409` after a correct code uses up the session.

## 6. Profile and contact error summary

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `400` | `BAD_REQUEST` | Wrong/expired OTP, contact mismatch, used session | Restart or retry |
| `401` | `UNAUTHORIZED` | Missing/expired token | Refresh once, then sign in |
| `403` | `FORBIDDEN` | Wrong role or inactive account | Do not retry |
| `404` | `PROFILE_NOT_FOUND` | No profile | Contact support |
| `409` | `CONFLICT` | Contact already used or verified | Reload profile |
| `422` | `VALIDATION_ERROR` | `phone` sent, bad country code, bad language, missing field | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Cooldown/send/attempt limit | Wait |
| `502` | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | Provider failure | Retry later |

## 7. Local testing

With `NODE_ENV=development`, any `@deligo.test` email and any `+35191000000X` phone uses `123456`,
with no real message. `customer@deligo.test` and `+351910000002` sign in to the seeded customer.
`+351910000001` and `driver.ready@deligo.test` belong to a Driver, so customer verify returns `403`.

Rate limits still apply to test contacts, including the 60-second cooldown and 5 codes per hour.
