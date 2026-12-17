# Customer App: Profile and Account

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The customer profile is split between the `users` row and the `customer_profiles` row. `GET
/profile/me` merges them into one view model.

## 1. Read the profile

### `GET /api/v1/profile/me`

Requires a Bearer token.

`200`:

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

| Field | Meaning |
|---|---|
| `id` | User id |
| `email`, `phone` | Sign-in contacts; `phone` is the E.164 value when present |
| `isEmailVerified`, `isPhoneVerified` | Which contact may be used to sign in |
| `firstName`, `lastName` | May be `null` for a brand-new OTP customer |
| `role` | Always `CUSTOMER` |
| `countryCode` | ISO country code, or `null` |
| `avatar` | Profile picture URL; maps from `profilePicture` |
| `referralCode` | The **generated** code. To show the code to share (it may be a custom code), use `GET /referrals/me` from [16 — Referrals and wallet](../16-referrals-and-wallet/README.md) |
| `preferredLanguage` | Lowercase `en` or `pt` |
| `profile.totalRides` | Completed ride count |
| `profile.averageRating` | Rating average |
| `profile.homeAddress`, `workAddress` | Formatted address string (you **write** a place object, see section 2) |
| `profile.emergencyContactNumber` | Free text |

`profile` is always the customer profile block for this role. The auth response uses a different
shape (`profilePicture`, uppercase `preferredLanguage`); do not mix them.

## 2. Update the profile

### `PATCH /api/v1/profile/me`

Send only the fields that changed.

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
  },
  "workAddress": {
    "formattedAddress": "Av. da Liberdade 10, Lisboa",
    "latitude": 38.7176,
    "longitude": -9.1430,
    "locality": "Lisboa",
    "postalCode": "1250-147",
    "countryCode": "PT"
  }
}
```

| Field | Rule |
|---|---|
| `firstName`, `lastName` | Text, at least 1 character |
| `avatar` | URL from `POST /api/v1/upload` with `folder=avatars` |
| `countryCode` | ISO 3166-1 alpha-2, any letter case |
| `preferredLanguage` | `en` or `pt`, any letter case |
| `homeAddress`, `workAddress` | A place object, `null` or `""`: see below |
| `emergencyContactNumber` | Text |
| `phone` | **Rejected** with `422`, even when `null` |
| `email` | Not editable here; silently ignored |
| Unknown fields | Silently dropped |

`null` is accepted only for `homeAddress` and `workAddress`.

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

Do not send the whole `GET /profile/me` object back: it contains `phone`, which
this route refuses.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile updated successfully",
  "data": {
    "id": "6f8ad65e-9006-45b5-b333-aa79272adf38",
    "email": "ana@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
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

The response is the full profile in `GET` shape. Replace the cached profile with it.

## 3. Avatar

1. `POST /api/v1/upload` as `multipart/form-data`:
   - `file`: JPEG, PNG or WEBP;
   - `folder`: `avatars`;
   - Bearer token required.
2. `201` returns `data.url`.
3. `PATCH /api/v1/profile/me` with `{ "avatar": "<data.url>" }`.

The upload route also accepts PDF, but a PDF is not a usable avatar. Maximum 10 MB.

## 4. Adding or verifying a contact

Contact changes are not part of `PATCH /profile/me`. They use a separate OTP flow because email and
phone are sign-in identifiers.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/profile/me/contact/request-otp` | Send a code to a new email or phone |
| POST | `/api/v1/profile/me/contact/verify-otp` | Prove ownership and save it |

The complete payloads, limits and error table are in
[customer-authentication-profile-and-contact-verification.md](../02-registration-and-approval/customer-authentication-profile-and-contact-verification.md#5-add-or-verify-a-missing-email-or-phone).

Key rules:

- A verified email/phone cannot be replaced through this flow.
- There is no contact resend endpoint; request a new code after 60 seconds and use the new session id.
- A contact code is for `CONTACT_VERIFY`, not customer sign-in.
- The successful verify response is the full profile, not just the contact.

## 5. Account status

A customer account is created `ACTIVE`. The customer can be suspended or deactivated by an Admin or
returned to `ACTIVE`.

| Status | What the app sees |
|---|---|
| `ACTIVE` | Normal access |
| `SUSPENDED` | Sign-in `403`; existing sessions are revoked |
| `DEACTIVATED` | Sign-in `403`; existing sessions are revoked |
| `PENDING_VERIFICATION` | Not a normal customer state; do not build a customer onboarding gate for it |

There is no customer self-service "delete account" endpoint in this API. A Customer can deactivate
their Customer profile (not the account) when the platform allows it: see
[deactivate and reactivate](customer-app-customer-module.md#6-deactivate-and-reactivate).

## 6. FCM token

`PATCH /api/v1/users/fcm-token`

```json
{ "fcmToken": "fcm-device-token" }
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "FCM token saved successfully",
  "data": {
    "message": "FCM token saved successfully."
  }
}
```

The same token is removed from any other user before it is saved to this one. The token is also
cleared by logout (unless `clearFcmToken: false`) and logout-all.

## 7. Errors

| Status | `code` / message | Cause | What to do |
|---|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token | Refresh once, then sign in |
| `403` | `FORBIDDEN` | Suspended or deactivated | Show message; sign out |
| `404` | `PROFILE_NOT_FOUND` | No user/profile | Contact support |
| `409` | `CONFLICT` | Contact already used or verified | Reload profile |
| `422` | `VALIDATION_ERROR` | `phone` sent, bad country code, bad language, bad avatar URL | Map `errorSources[].path` |
| `429` | `RATE_LIMIT_EXCEEDED` | Contact request limits | Wait |
| `502` | `OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED` | Contact code could not be sent | Retry later |
