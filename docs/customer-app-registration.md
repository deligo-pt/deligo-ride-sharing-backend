# Customer Authentication, Profile & Contact Verification

A guide for Web and Mobile (React Native / Flutter) developers building the **customer** app.

- **Base URL (local):** `http://localhost:3000/api/v1`. All paths below start with `/api/v1`.
- **Request body:** JSON with `Content-Type: application/json` (file upload is the exception).
- Driver, operator and admin sign-in are in their own guides ([index](README.md)).

---

## 1. Overview & Key Rules (Plain English Summary)

### How customer sign-in works

Customers have **no password**. They sign in with one of these:

| Method    | How it proves who they are                                  |
| --------- | ----------------------------------------------------------- |
| Phone OTP | A 6-digit code sent by SMS (Portuguese `+351` numbers only) |
| Email OTP | A 6-digit code sent by email                                |
| Google    | A Google ID token from the Google SDK                       |
| Facebook  | A Facebook access token from the Facebook SDK               |
| Apple     | An Apple identity token from Sign in with Apple             |

**There is no separate sign-up.** If no account matches, the first successful sign-in creates one, with a customer profile and a wallet. If an account matches, the customer is signed in to it.

### Tokens

| Token         | Lifetime                      | Used for                                                    |
| ------------- | ----------------------------- | ----------------------------------------------------------- |
| Access token  | 15 minutes (`expiresIn: 900`) | `Authorization: Bearer <accessToken>` on protected requests |
| Refresh token | 1 day or 30 days              | Getting a new pair of tokens                                |

| Sign-in method          | Refresh session length                                          |
| ----------------------- | --------------------------------------------------------------- |
| Phone or email OTP      | **Always 1 day** (there is no "remember me" option)             |
| Google, Facebook, Apple | **30 days** by default; 1 day if you send `"rememberMe": false` |

Each successful refresh starts a new 1-day or 30-day period. These are the default lifetimes; server settings can change the token expiry.

### Response format

Success:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {}
}
```

Error:

```json
{
  "success": false,
  "statusCode": 422,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [{ "path": "email", "message": "Either email or contactNumber is required" }]
}
```

`errorSources` is always an array. For errors that aren't about one field, `path` is `""`. Wrong one-time-code errors also have `meta.attemptsRemaining` ([example](#what-to-do-when-verify-fails)). A development server also adds a `stack` field; never depend on it.

### Five rules that prevent most bugs

1. **Run only one refresh at a time.** Reusing an old refresh token signs the customer out everywhere ([Flow C](#flow-c-refreshing-expired-access-tokens--logout)).
2. **Always store the newest refresh token** (mobile). The old one stops working as soon as you refresh.
3. **Always send the latest refresh token on logout** ([why](#logout)).
4. **In `PATCH /profile/me`, send only the fields you changed.** Sending `phone`, even as `null`, fails.
5. **The phone field has two names:** `contactNumber` when signing in, `phone` when adding a contact to an existing account.

---

## 2. Web vs. Mobile Client Setup (Crucial Differences)

| Topic                      | Web (browser)                                                         | Mobile (React Native / Flutter)                                                  |
| -------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Platform header            | **Do not send** `x-client-platform`                                   | Send `x-client-platform: mobile` on social login, OTP verify, refresh and logout |
| Cookies                    | Send `credentials: 'include'` on every auth request                   | Not needed                                                                       |
| Where the refresh token is | An `HttpOnly` cookie, stored by the browser. JavaScript can't read it | In the JSON response: `data.tokens.refreshToken`                                 |
| Where you store it         | Nowhere; the browser does it                                          | Secure storage (Keychain, Keystore, Expo SecureStore, `flutter_secure_storage`)  |
| Refresh request body       | `{}`                                                                  | `{ "refreshToken": "..." }`                                                      |
| Logout request body        | `{}`                                                                  | `{ "refreshToken": "..." }`                                                      |
| Access token               | Keep in memory. After a page reload, call refresh to get a new one    | Keep in memory or secure storage                                                 |

### How the server decides you are "mobile"

It checks in this order:

1. The `x-client-platform` (or `x-platform`) header. `mobile`, `android` or `ios` means mobile. **Any other value means web.**
2. If there is no platform header: `"includeRefreshToken": true` in the body means mobile (OTP verify, social login and refresh).
3. Otherwise: a native-app `User-Agent` (`okhttp`, `Dart`, `CFNetwork`, `Expo`, `ReactNative`) means mobile.

Always send the header instead of relying on 2 or 3. Logout returns no tokens, so the header has no effect there; sending it is harmless.

> **Mobile warning:** on refresh, send **both** the header and the token in the body.
>
> - Token in the body but not detected as mobile: the old token is used up and the response contains **no new refresh token**. The customer has to sign in again.
> - No token in the body (relying on the app's cookie jar): the new refresh token comes back **only as a cookie**, even with the mobile header.

### Cookie rules (web)

| Property   | Value                                                        |
| ---------- | ------------------------------------------------------------ |
| Name       | `rt_customer`                                                |
| `HttpOnly` | Yes                                                          |
| `Path`     | `/api/v1/auth` (the browser sends it only to auth endpoints) |
| `SameSite` | `Lax` by default (server setting `SAMESITE_COOKIE`)          |
| `Secure`   | On in production, and whenever `SAMESITE_COOKIE=none`        |
| `Max-Age`  | 1 day or 30 days, matching the session                       |

- If your web app and the API are on **different sites**, a `Lax` cookie is not sent with your requests. Ask the backend team to set `SAMESITE_COOKIE=none` (this needs HTTPS). Browsers that block third-party cookies may still block it.
- Your web origin must exactly match an entry in the server's `CORS_ORIGIN` setting. A development server with nothing set allows `http://localhost:3000` and `http://localhost:5173`. A blocked origin gets a `500` response without CORS headers, so the browser shows a CORS/network error.
- If the same browser may also hold a driver, operator or admin session, send `X-Auth-Portal: customer` on refresh and logout, otherwise refresh answers `400 AMBIGUOUS_PORTAL`.
- The only request headers allowed cross-origin are `Content-Type`, `Authorization`, `X-Client-Platform`, `X-Platform`, `X-Auth-Portal`, `X-Request-Id`, `X-Correlation-Id`, `X-Operator-Id`, `X-Step-Up-Token` and `Idempotency-Key`. Scripts can read the `X-Request-Id`, `X-Correlation-Id` and `Idempotent-Replay` response headers.
- If the cookie is in the request and the body has no `refreshToken`, a refresh **never** returns the refresh token in JSON.

### Minimal request examples

Web:

```js
await fetch(`${API}/auth/refresh-token`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({}),
});
```

Mobile (React Native):

```js
await fetch(`${API}/auth/refresh-token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-client-platform': 'mobile' },
  body: JSON.stringify({ refreshToken: await secureStore.get('refreshToken') }),
});
```

`API` and `secureStore` stand for your own base URL and storage wrapper.

---

## 3. Step-by-Step API Flows (with Exact JSON Request & Response Examples)

IDs, tokens and personal details below are example values. In responses, `<accessToken>` and `<refreshToken>` stand for long JWT strings.

### Flow A: Phone or Email OTP Login / Registration

```text
request-otp  ->  (customer receives a code)  ->  verify-otp
                          └── resend-otp, if the code didn't arrive
```

#### OTP rules

| Rule               | Value                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Code format        | 6 digits                                                                                    |
| Code expiry        | 5 minutes (`expiresIn: 300`, in seconds)                                                    |
| Session lifetime   | 15 minutes from the first request. Resending does **not** extend it                         |
| Cooldown           | 60 seconds between codes                                                                    |
| Resends            | At most 3 per session                                                                       |
| Per email or phone | At most 5 codes per hour (requests and resends together)                                    |
| Wrong guesses      | At most **5** per session. The 5th ends the session. Resending does **not** reset the count |

#### Step 1: `POST /api/v1/auth/customer/request-otp`

Send **exactly one** of `email` or `contactNumber`. `referralCode` is optional.

```json
{ "email": "ana@example.com" }
```

```json
{ "contactNumber": "912 345 678", "referralCode": "DLABC234" }
```

Phone numbers can be in local or international format. The server converts them to `+351912345678`. Other countries are rejected with `422`. Emails are trimmed and lowercased.

Response `200`:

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

Good to know:

- The response doesn't say whether the account is new. You learn that after verification.
- For an email that belongs to a driver, fleet manager or admin, or for a blocked account, this step can still succeed. The `403` comes at verify.
- SMS sign-in finds an existing account only if that phone number is **verified** on it. Otherwise, verifying creates a new account.
- A `referralCode` is only attached to a new account, but it is checked on **every** request, so an invalid one returns `400` whether or not the contact already has an account (the response never reveals that). It is trimmed and upper-cased. The code must belong to an active customer, driver or operator; the codes of suspended, deleted and admin accounts are invalid. It starts **no cooldown** and doesn't count toward the hourly limit, so the customer can fix it and retry right away (general [request limits](#request-limits) still apply).
- Sign-in codes are sent with English wording.

#### Step 2: `POST /api/v1/auth/customer/verify-otp`

Send the `authSessionId`, the `otp`, and the **same** email or phone number as in step 1.

```json
{
  "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
  "email": "ana@example.com",
  "otp": "482913"
}
```

For SMS, replace `email` with `"contactNumber": "+351912345678"`.

Response for a new account (`201`, mobile client):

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

- **Existing customer:** status `200`, message `Logged in successfully`, `isNewUser: false`.
- **Web client:** `data.tokens` has only `accessToken` and `expiresIn`. The refresh token arrives as a cookie.
- **New OTP accounts have no name.** When `isNewUser` is `true`, ask for it and save it with [Flow D](#flow-d-updating-profile--adding-missing-emailphone-via-otp).
- The `user` object here differs from the profile: it uses `profilePicture` and `preferredLanguage: "EN" | "PT"`, while `GET /profile/me` uses `avatar` and `"en" | "pt"`.

#### Step 3 (optional): `POST /api/v1/auth/customer/resend-otp`

```json
{ "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d" }
```

You may also send `email` or `contactNumber`; it must match the session.

Response `200` (the `authSessionId` stays the same, and the previous code stops working):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code resent successfully",
  "data": {
    "authSessionId": "6832afb7-5af7-46e9-8e28-f64c8d08414d",
    "channel": "EMAIL",
    "maskedTarget": "a***a@example.com",
    "expiresIn": 300
  }
}
```

Disable the "Resend" button for 60 seconds after each send.

| Resend result                                                  | Meaning                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `429` `Please wait N seconds before requesting a new OTP`      | Still in the cooldown                                                                                            |
| `429` `Maximum OTP resend limit reached for this session...`   | All 3 resends are used. Go back to step 1                                                                        |
| `429` `Too many OTP requests. Please try again after an hour.` | The hourly limit for this email or phone is reached                                                              |
| `404`                                                          | The session is gone. Go back to step 1                                                                           |
| `502`                                                          | The previous code no longer works either, and the failed try counts as a resend. Wait 60 seconds, then try again |

If **step 1** returns `502`, no session or cooldown is kept, so the customer can try again right away. The try still counts toward the hourly limit.

#### What to do when verify fails

A wrong code returns the number of tries left:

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

When the last try is used, the response is `429` with `"meta": { "attemptsRemaining": 0 }`. Read this field instead of counting yourself. Only these wrong-code and too-many-tries errors include it.

| Status | `message`                                                               | What to do                                                                                                              |
| ------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `400`  | `Invalid verification code`                                             | Let the customer try again. Show `meta.attemptsRemaining` if you like                                                   |
| `400`  | `Email does not match the verification session` (or `Phone number ...`) | Send the same contact as in step 1. This still uses up one of the 5 tries (this response has no `meta`)                 |
| `400`  | `Verification code has expired. Please request a new one.`              | The session is gone. Go back to step 1                                                                                  |
| `400`  | `Verification session already used.`                                    | Usually a double tap. Disable the button while a request is running                                                     |
| `400`  | code `OTP_FLOW_MISMATCH`                                                | The `authSessionId` came from another flow. Use customer sessions only here                                             |
| `403`  | (explains the reason)                                                   | Not a customer account, an inactive account, or the contact changed. Show the message                                   |
| `404`  | `Verification session expired or not found. Please request a new OTP.`  | Expired or already used. Go back to step 1. (Resend says `Signup session expired or not found. Please restart signup.`) |
| `409`  | (already exists)                                                        | The email or phone can't be used for a new account. Suggest another sign-in method or support                           |
| `429`  | `Too many invalid attempts. Session terminated for security.`           | 5 wrong tries (`meta.attemptsRemaining: 0`). Go back to step 1                                                          |

After a correct code, the session is used up even if the request then fails with `403` or `409`.

---

### Flow B: Social Login

Get a token with the provider's SDK in your app, then send it to the API. All three endpoints return the same response shape.

#### Request bodies

`POST /api/v1/auth/google`

```json
{ "idToken": "<Google ID token>" }
```

`POST /api/v1/auth/facebook`

```json
{ "accessToken": "<Facebook user access token>" }
```

`POST /api/v1/auth/apple`

```json
{
  "idToken": "<Apple identity token>",
  "user": { "firstName": "Ana", "lastName": "Silva" }
}
```

Apple gives your app the customer's name only on the **first** authorization. Pass it as `user` then, or it is lost.

Optional fields for all three:

| Field                 | Default | Notes                                                                        |
| --------------------- | ------- | ---------------------------------------------------------------------------- |
| `rememberMe`          | `true`  | `true` = 30-day session, `false` = 1 day                                     |
| `referralCode`        | none    | Attached only when a new account is created. If invalid for a new account, `400` |
| `preferredLanguage`   | `"EN"`  | **Uppercase** `"EN"` or `"PT"` only. Used only when a new account is created |
| `includeRefreshToken` | none    | Mobile fallback; prefer the header                                           |

Response `200` (mobile client):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in with Apple successfully",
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

The message names the provider (`Google`, `Facebook` or `Apple`). Web clients get no `refreshToken` in JSON. Unlike OTP verify, social login **always returns `200` and has no `isNewUser` field**. If you need onboarding, check for missing profile details.

#### Which emails count as verified

| Provider | Email treated as verified?                                       |
| -------- | ---------------------------------------------------------------- |
| Google   | Yes. A Google token with an unverified email is rejected (`401`) |
| Apple    | Only if Apple's token says the email is verified                 |
| Facebook | **Never**                                                        |

#### How accounts are linked

1. **This social account is already linked:** the customer is signed in to the linked account.
2. **Verified email that matches a customer account:** the social login is linked to that account.
3. **Verified email that matches a driver, fleet manager or admin:** `403`.
4. **Unverified email that any account already uses:** `409`, with this message: `An account with this email already exists. Sign in with an email code, Google or Apple instead.` Show it and offer those options. This is common with Facebook.
5. **No match, or the provider gave no email:** a new account is created.

Suspended or deactivated accounts get `403`.

#### Important: the first proof of email ownership

Say an account's email was never verified (for example, it was created with Facebook). The first time someone **proves** they own that email, by email OTP or by a verified Google or Apple login, the server:

- removes the older linked sign-in methods (including Facebook),
- signs out all older sessions,
- removes the push token, and
- removes the phone number from the account.

This protects the real owner of the email. In your app, don't assume that `phone` or an old social link is still there. A removed Facebook login then gets the `409` from rule 4. Adding or verifying a contact through [Flow D](#flow-d-updating-profile--adding-missing-emailphone-via-otp) does not trigger this cleanup.

---

### Flow C: Refreshing Expired Access Tokens & Logout

#### `POST /api/v1/auth/refresh-token`

Web (with `credentials: 'include'`):

```json
{}
```

Mobile (with `x-client-platform: mobile`):

```json
{ "refreshToken": "<refreshToken>" }
```

Response `200`, web:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": { "tokens": { "accessToken": "<accessToken>", "expiresIn": 900 } }
}
```

Response `200`, mobile:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": {
    "tokens": {
      "accessToken": "<accessToken>",
      "refreshToken": "<refreshToken>",
      "expiresIn": 900
    }
  }
}
```

Every refresh **replaces** the refresh token. Save the new one before you do anything else. If both a body token and a cookie are sent, the body token is used.

> ### ⚠️ Never send two refresh requests at the same time
>
> A refresh token works **once**. If the same token is sent twice, even at the same moment, the server treats it as stolen: it **revokes all of the customer's sessions, on every device**.
>
> - Share one in-progress refresh between all requests that need it ("single flight").
> - On web, also coordinate **between browser tabs**, because they share one cookie.
> - Don't add automatic retries to the refresh request. If the server processed it but the response was lost, sending the old token again triggers this protection.

Web example (one refresh per tab, and one tab at a time):

```js
let refreshPromise = null;

export function refreshAccessToken() {
  refreshPromise ??= navigator.locks
    .request('deligo-auth-refresh', async () => {
      const res = await fetch(`${API}/auth/refresh-token`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = await res.json();
      if (!res.ok) throw Object.assign(new Error(body.message), { status: res.status });
      return body.data.tokens.accessToken;
    })
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}
```

Mobile apps need the same shared-promise (Dart: shared `Future`) pattern, without the browser lock.

#### When to refresh

1. A **protected** request returns `401`.
2. If you already have a newer access token than the one that request used, just retry with it.
3. Otherwise, run the single refresh, then retry the request **once**.
4. If refresh returns `401` or `403`, delete your tokens and show the sign-in screen.

An expired access token returns `401` with code `UNAUTHORIZED` (not a special "token expired" code). Don't try to refresh after a `401` from a sign-in endpoint or from refresh itself.

| Refresh response                                                                                         | Meaning                                                                                  |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `401` `Refresh token is required`                                                                        | No body token and no cookie. On web, check `credentials: 'include'` and the cookie rules |
| `401` `Session revoked due to detected token reuse security violation` (or `... concurrent token reuse`) | An old token was reused. All sessions are now revoked                                    |
| `401` `This session was logged out. Please sign in again.`                                               | Logged out                                                                               |
| `401` `Session has been revoked. Please sign in again.`                                                  | Revoked by the server                                                                    |
| `401` (expired or invalid token)                                                                         | Sign in again                                                                            |
| `403` (account suspended, deactivated or inactive)                                                        | Show the message and sign out                                                            |

#### Logout

`POST /api/v1/auth/logout`

**Always send the latest refresh token** (mobile: in the body; web: the cookie). The `Authorization` header is optional.

Web (with `credentials: 'include'`):

```json
{}
```

Mobile:

```json
{
  "refreshToken": "<refreshToken>",
  "fcmToken": "<this device's push token>"
}
```

The server ends the session that the refresh token belongs to. If you also send a valid access token from a **different** session (for example, one from before your latest refresh), it ends **both**. Their access tokens stop working right away. An invalid or expired access token is ignored, and an expired refresh token can still be used to log out.

> ⚠️ **An access token alone is not enough.** If you send only an access token from before your latest refresh, with no refresh token, the server can't find your current session, and **it stays signed in**. The same applies if you send an old, already replaced refresh token.

- Wait for any refresh in progress to finish first (on web, run logout under the same lock). Otherwise the refresh can create a new session that your logout request doesn't know about.
- `fcmToken` (optional): clears the saved push token only if it matches this device's token. If you leave it out, the account's saved push token is cleared, whichever device set it.
- `clearFcmToken: false` (optional): keeps the push token.

Response `200` (the refresh cookie is also cleared):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged out successfully",
  "data": { "message": "Successfully logged out" }
}
```

Logout returns `200` even if there was no valid session to end. Delete your local tokens whatever the response is.

---

### Flow D: Updating Profile & Adding Missing Email/Phone via OTP

All requests here need `Authorization: Bearer <accessToken>`.

#### `GET /api/v1/profile/me`

Response `200`:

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
    "referralCode": "DLBY2A34",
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

#### `PATCH /api/v1/profile/me`

All fields are optional. Send only what changed.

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

| Field                                                  | Rule                                                      |
| ------------------------------------------------------ | --------------------------------------------------------- |
| `firstName`, `lastName`                                | Text, at least 1 character                                |
| `avatar`                                               | A URL from our upload API, `avatars` folder (see below)   |
| `countryCode`                                          | 2-letter ISO country code, such as `PT` (any letter case) |
| `preferredLanguage`                                    | `en` or `pt` (any letter case)                            |
| `homeAddress`, `workAddress`, `emergencyContactNumber` | Addresses: see below. Number: text, `""` removes it       |

- Only `homeAddress` and `workAddress` accept `null`.
- **`phone` cannot be edited here.** Sending it, even as `null`, returns `422`. So don't send the whole profile object back.
- `email` can't be edited here either. It is **silently ignored** (`200`, nothing changes), like other unknown fields.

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

Response `200` has the message `Profile updated successfully` and the full profile in `data`, in the same shape as `GET`.

#### Uploading an avatar

1. `POST /api/v1/upload` as `multipart/form-data`, with the image in the `file` field and `folder` = `avatars`. Let your HTTP library set `Content-Type`. Maximum 10 MB. Use JPEG, PNG or WEBP (the upload API also accepts PDF, which isn't a usable avatar).
2. Response `201`:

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

3. Save it with `PATCH /api/v1/profile/me` and `{ "avatar": "<data.url>" }`.

#### Adding a missing email or phone

This is for **customers only**. It lets a customer add a contact that isn't verified yet, and later sign in with it.

| Profile says             | Show                                     |
| ------------------------ | ---------------------------------------- |
| `isEmailVerified: false` | "Add email" or "Verify email"            |
| `isPhoneVerified: false` | "Add phone" or "Verify phone"            |
| The flag is `true`       | No add or change button for that contact |

An unverified value can be verified or replaced this way. **A verified email or phone can't be replaced**, even by sending the same value again. There is currently no self-service way to change one.

**Step 1: `POST /api/v1/profile/me/contact/request-otp`**

`type` is `"EMAIL"` or `"PHONE"` (uppercase). Send only the matching field.

```json
{ "type": "EMAIL", "email": "ana@example.com" }
```

```json
{ "type": "PHONE", "phone": "912 345 678" }
```

Response `200`:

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

The email or SMS uses the customer's `preferredLanguage` and says it is for verifying a contact. Nothing is saved to the account yet.

**There is no resend endpoint** for contact codes. To send again, call `request-otp` again after 60 seconds, and use the **new** `authSessionId`. (`/auth/customer/resend-otp` does not work for contact sessions.)

**Disable the send button for 60 seconds.** A request made during the cooldown returns `429` and sends nothing. It does **not** count toward the hourly limits: 5 codes per hour for each account, and 5 for each email or phone. The general [request limits](#request-limits) still count every request, so repeated tapping can still be blocked for a while.

**Step 2: `POST /api/v1/profile/me/contact/verify-otp`**

Send only these two fields:

```json
{
  "authSessionId": "5e0a38b1-6ccb-4c25-b339-da2f7adcfead",
  "otp": "482913"
}
```

Response `200`:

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

The customer stays signed in; no new tokens are needed. Replace your cached profile with `data`.

#### Contact errors

| Status                                                                              | When                                                                                | What to do                                                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `400`                                                                               | Wrong code, expired code, session already used, or `OTP_FLOW_MISMATCH`              | Wrong code (has `meta.attemptsRemaining`): try again. Otherwise request a new code |
| `403`                                                                               | Not a customer account                                                              | Don't show this feature                                                            |
| `404`                                                                               | Session expired or ended, or it belongs to another account                          | Request a new code                                                                 |
| `409` `Verified contact cannot be replaced directly`                                | This account already has a verified contact of this type (at request **or** verify) | Reload the profile and hide the add button                                         |
| `409` `This email address is already in use by another account` (or `phone number`) | It can't be used on this account (at request **or** verify)                         | Ask for a different one, or direct the customer to support                         |
| `429` `Too many invalid attempts...`                                                | 5th wrong guess (`meta.attemptsRemaining: 0`). Later tries return `404`             | Request a new code                                                                 |
| `429` (other)                                                                       | Cooldown or send limit                                                              | Wait, then try again                                                               |
| `502`                                                                               | The email or SMS could not be sent                                                  | Let the customer try again. The try still counts toward the account's hourly limit |

A contact code expires after 5 minutes. A `409` after a correct code uses up the session, so start again.

---

## 4. Local Development & Testing Cheat Sheet

### Fixed test code

When the server runs with `NODE_ENV=development`, these test contacts always get the code **`123456`**, and **no real email or SMS is sent** to them:

| Test contact                                 | Examples                          |
| -------------------------------------------- | --------------------------------- |
| Any email ending in `@deligo.test`           | `anything@deligo.test`            |
| Phone numbers `+35191000000X` (`X` = 0 to 9) | `+351910000007`, or `910 000 007` |

- This works for customer `request-otp`, customer `resend-otp`, contact `request-otp`, and Driver/Operator sign-up `request`/`resend` for a test e-mail.
- The server console shows a line starting with `🔑 [DEV OTP]` when a test code is issued.
- `NODE_ENV` must be set to exactly `development`. **If it is not set, the server runs as production** and the fixed code doesn't work.
- Never use `NODE_ENV=development` on a server reachable from the internet: anyone could sign in to test-contact accounts.

### Other emails and numbers in development

They get a random code. **If real SMTP or BulkGate credentials are configured, a real message is sent.** If they aren't, a development server prints the message in its console. Use test contacts to avoid messaging real people.

### Seeded accounts

Create them with `npm run seed:dev` on a local database (see the [README](../README.md)).

| Contact                                       | What happens in the customer app                                    |
| --------------------------------------------- | ------------------------------------------------------------------- |
| `customer@deligo.test` or `+351910000002`     | Signs in to the seeded customer (email and phone are both verified) |
| `+351910000001` or `driver.ready@deligo.test` | Belongs to a driver, so customer verify returns `403`               |

### Quick test

```bash
# 1. Request a code
curl -s -X POST http://localhost:3000/api/v1/auth/customer/request-otp \
  -H 'Content-Type: application/json' \
  -d '{"contactNumber":"+351910000007"}'

# 2. Verify it as a mobile client (paste the authSessionId from step 1)
curl -s -X POST http://localhost:3000/api/v1/auth/customer/verify-otp \
  -H 'Content-Type: application/json' \
  -H 'x-client-platform: mobile' \
  -d '{"authSessionId":"PASTE_ID","contactNumber":"+351910000007","otp":"123456"}'
```

### Testing tips

- **Rate limits still apply** to test contacts, including the 60-second cooldown and 5 codes per hour.
- To test "add a missing contact", first create a fresh account with one test contact, then add another one that no account has verified.
- A phone number you verify stays attached to that account, so you may run out of the ten test numbers. Reset your **local** database if needed.
- There is no test shortcut for Google, Facebook or Apple. They need real provider tokens and matching server credentials.

---

## 5. Common Error Codes & Troubleshooting Table

Use the HTTP status and `code` first. Several different errors share a code, so `message` explains which one happened.

| Status | `code`                                             | Typical causes                                                                                                                                                          | What the frontend should do                                                                                                                             |
| ------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `BAD_REQUEST`, `OTP_FLOW_MISMATCH`                 | Wrong or expired code, contact mismatch, used session, invalid referral code, Facebook not configured on the server. Uploads also use `NO_FILE` and `INVALID_FILE_TYPE` | Show a helpful message. Let the customer retry a wrong code; restart the flow if the session is expired or used. Don't sign them out                    |
| `401`  | `UNAUTHORIZED`                                     | Missing, invalid or expired access token; revoked session; inactive account; bad refresh token or social token                                                          | Protected request: refresh once, then retry once. Refresh failed: sign out. Social login: restart the provider sign-in                                  |
| `403`  | `FORBIDDEN`                                        | Non-customer account, suspended or deactivated account, social login not allowed                                                                                        | Don't retry. Show the message and a support option. From refresh: also sign out                                                                         |
| `404`  | `NOT_FOUND`, `PROFILE_NOT_FOUND`                   | OTP session expired, used or not found; missing profile; wrong URL (`Route not found`)                                                                                  | For an OTP session, request a new code. Otherwise check the path                                                                                        |
| `409`  | `CONFLICT`                                         | Email or phone already used; verified contact can't be replaced; social email belongs to an existing account                                                            | Don't retry the same value. Show the message; offer another contact or sign-in method. For a verified contact, reload the profile                       |
| `422`  | `VALIDATION_ERROR`                                 | Missing or badly formatted field, non-Portuguese phone, `phone` sent in profile update, lowercase social `preferredLanguage`                                            | Show each `errorSources[].message` next to the field in `errorSources[].path`                                                                           |
| `429`  | `RATE_LIMIT_EXCEEDED`                              | Cooldown, send limit, too many wrong codes, or too many requests                                                                                                        | Don't retry automatically. Disable the button. If the session ended (5 wrong codes), start again; otherwise wait                                        |
| `502`  | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | The email or SMS provider did not accept the message                                                                                                                    | Show "We couldn't send the code. Please try again.". After a failed **resend**, wait 60 seconds |
| `413`  | `FILE_TOO_LARGE`                                   | Uploaded file is over 10 MB                                                                                                                                             | Ask for a smaller file                                                                                                                                  |
| `500`  | `INTERNAL_SERVER_ERROR`                            | Server error, or a web origin blocked by CORS                                                                                                                           | Show a general error. In local web development, check `CORS_ORIGIN`                                                                                     |

### Request limits

| Where                                   | Limit                                                                                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer OTP and social login endpoints | Per 15 minutes: 20 per IP address for each endpoint, and 10 for each email, phone number or `authSessionId` (counted across these endpoints) |
| Contact endpoints                       | Per 15 minutes, for each endpoint: 10 per account, 20 per IP address                                                                         |
| Upload endpoints                        | 30 per minute per account                                                                                                                    |
| Whole API                               | 120 per minute per IP address                                                                                                                |

When one of the limits in this table blocks a request, the response has a `Retry-After` header (seconds). The OTP cooldown, send and wrong-code limits don't send it. A web app on another origin can't read it, because the API doesn't expose that header through CORS. Use your own 60-second timer.

### Quick troubleshooting

| Problem                                          | Check                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Web: refresh says `Refresh token is required`    | `credentials: 'include'`, `CORS_ORIGIN`, and the `SameSite` / `Secure` cookie settings                  |
| Mobile: no `refreshToken` in the response        | Send `x-client-platform: mobile`; for refresh, also send the token in the body                          |
| Customers are suddenly signed out on all devices | Two refreshes using one token: check for parallel calls, multiple tabs, retries, or an old stored token |
| Customer is signed out after 1 day               | Expected for OTP sign-in if the app doesn't refresh within a day                                        |
| Customer is still signed in after logout         | Send the **latest** refresh token with the logout request, after any refresh in progress has finished   |
| `123456` doesn't work                            | `NODE_ENV=development`, and the contact is a test contact                                               |
| Profile update returns `422`                     | Remove `phone` and any `null` values                                                                    |
| Contact `request-otp` returns `422` for a phone  | The field is `phone`, not `contactNumber`, and `type` is `PHONE`                                        |
