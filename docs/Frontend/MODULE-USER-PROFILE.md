# User and Profile

## Navigation

- Module Purpose
- Panels That Use This Module
- Account Status Values
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Authentication and Roles, File Upload, Driver and KYC, Notifications.

## Module Purpose

User and Profile covers what an account looks like after sign-in: reading and editing the profile, adding a missing contact, and the administrator tools to list accounts, change an account's status and invite other administrators. Sign-in, sign-up and passwords are in Authentication and Roles.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Read and edit the profile, add a missing e-mail or phone. |
| Driver Panel | Read the profile. Editing the Driver profile (online switch, position) is in Driver and KYC. |
| TVDE Operator Panel | Read the profile. Editing is not available for this role. |
| Fleet Manager Panel | Read the profile. Editing is not available for this role. |
| Admin Panel | List users, change a user's status, invite another Admin, resend or accept an invitation. |
| Super Admin Panel | Everything the Admin Panel can do, plus inviting Super Admins and changing an administrator's status. |

## Account Status Values

| Status | Meaning |
|---|---|
| `ACTIVE` | The account can be used. |
| `PENDING_VERIFICATION` | A new account that has not finished activation. Drivers and Operators may sign in to finish onboarding; invited Admins must first accept the invitation. |
| `SUSPENDED` | The account cannot sign in. Only an Admin can lift it. |
| `DEACTIVATED` | The account cannot sign in. Only an Admin can lift it. |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Get my profile | GET | `/api/v1/profile/me` | All panels |
| Update my profile (Customer) | PATCH | `/api/v1/profile/me` | All panels |
| Add a contact (step 1: request code) | POST | `/api/v1/profile/me/contact/request-otp` | Customer Panel |
| Add a contact (step 2: verify code) | POST | `/api/v1/profile/me/contact/verify-otp` | Customer Panel |
| List users | GET | `/api/v1/users` | Admin Panel, Super Admin Panel |
| Change a user's status | PATCH | `/api/v1/users/:userId/status` | Admin Panel, Super Admin Panel |
| Invite an administrator | POST | `/api/v1/auth/admin/create` | Admin Panel, Super Admin Panel |
| Resend an administrator invitation | POST | `/api/v1/auth/admin/resend-invite` | All panels (public endpoint) |
| Accept invitation - set password | POST | `/api/v1/auth/admin/set-password` | All panels (public endpoint) |
| Invite a Super Admin | POST | `/api/v1/auth/admin/create` | Super Admin Panel |
| Change an administrator's status | PATCH | `/api/v1/users/:userId/status` | Super Admin Panel |

## API Reference

### Get my profile

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/profile/me` |
| **Purpose** | Loads the signed-in account's identity and profile for the account screen and for the app's start-up. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Profile and push token › Get my profile |

The signed-in account's profile. `profile` is the Customer or Driver profile; for every other role it is `null`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "<uuid>",
    "email": "user@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "en",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": null,
      "workAddress": null,
      "emergencyContactNumber": null
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `PROFILE_NOT_FOUND` | The account no longer exists. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Works for every role. `profile` holds the Customer or Driver profile; other roles get `profile: null`.
- `preferredLanguage` is returned as `en` or `pt` (lower case), unlike the stored `EN` / `PT`.
- `avatar` is the stored profile picture URL, or `null`.
- A Driver's `profile` includes `isAvailable` (the online flag) and the last known position.

**Frontend integration notes (recommendations)**

- Call it once after sign-in and again after a profile or contact change. Keep the result in app state.
- Use `isEmailVerified` and `isPhoneVerified` to decide whether to offer *Add a contact*.

Related Documentation: API Error Handling.

### Update my profile (Customer)

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/profile/me` |
| **Purpose** | Lets a Customer change name, avatar, language, country and saved addresses. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account; this section is the Customer's. A Driver uses the same route with its own body (Driver Panel Guide). Any other role gets `400 PROFILE_UPDATE_FAILED`, not `403`. |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Profile › Update my profile (Customer) |

Updates the Customer profile. Send only the fields you want to change. The **phone number cannot be changed here** (sending `phone` is a `422`); add a missing contact with the contact-verification requests below. `avatar` must be a URL returned by the upload API (`folder=avatars`).

**Request body**

```json
{
  "firstName": "Ana",
  "lastName": "Silva",
  "preferredLanguage": "pt",
  "homeAddress": "Rua Augusta 100, Lisboa",
  "workAddress": "Av. da Liberdade 200, Lisboa",
  "emergencyContactNumber": "+351912345678"
}
```

- `preferredLanguage`: `en` or `pt` (any case).
- `countryCode`: ISO 3166-1 alpha-2, e.g. `PT`.
- `avatar`: upload URL from folder `avatars`.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `firstName` | string | No | At least 1 character. |
| `lastName` | string | No | At least 1 character. |
| `avatar` | URL | No | Must be a file URL returned by the upload API with folder `avatars` (`422` otherwise). |
| `countryCode` | string | No | ISO 3166-1 alpha-2 code, for example `PT`. Trimmed and upper-cased by the backend. An unsupported code fails with `422`. |
| `preferredLanguage` | string | No | `en` or `pt`, any case. |
| `homeAddress` | string | No | Free text. No length or format check. |
| `workAddress` | string | No | Free text. No length or format check. |
| `emergencyContactNumber` | string | No | Free text. Not checked as a phone number. |
| `phone` | not allowed | No | Sending `phone` fails with `422`. Use *Add a contact*. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile updated successfully",
  "data": {
    "id": "<uuid>",
    "email": "user@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "pt",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": "Rua Augusta 100, Lisboa",
      "workAddress": "Av. da Liberdade 200, Lisboa",
      "emergencyContactNumber": "+351912345678"
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Unknown/forbidden field (`phone`), invalid `preferredLanguage` / `countryCode` / `avatar` URL. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 400 | `PROFILE_UPDATE_FAILED` | The signed-in role is neither Customer nor Driver (this route has no role guard, so it is not `403`). |

**Validation rules (backend)**

- Fields not listed above are ignored without an error. `null` is not accepted for any field (`422`); to clear an address, send an empty string.

**Business rules (backend)**

- Only the fields you send change. The response is the full profile, read again after the update (same shape as *Get my profile*).
- A role other than Customer or Driver is validated with the Customer schema and then refused with `400 PROFILE_UPDATE_FAILED`.

**Side effects**

- Updates the user record and the customer profile in one transaction. Nothing is sent to other users.

**Frontend integration notes (recommendations)**

- Upload the avatar first (see File Upload), then send the returned URL.
- Do not send `phone`, even unchanged.

Related Documentation: API Error Handling.

### Add a contact (step 1: request code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/profile/me/contact/request-otp` |
| **Purpose** | Starts adding a missing e-mail address or phone number to a Customer account, by sending a code to it. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Profile › Add a contact (step 1: request code) |

Customers sign in with e-mail **or** phone. This adds the missing one after proving ownership. `type` is `EMAIL` (send `email`) or `PHONE` (send `phone`, a Portuguese number); sending the other field is a `422`. The code is delivered by e-mail/SMS.

**Next:** call *Add a contact (step 2: verify code)* with the code the Customer received.

**Request body**

```json
{
  "type": "PHONE",
  "phone": "+351912345678"
}
```

- `type: "EMAIL"` with `email` is the other variant.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `type` | enum | Yes | `EMAIL` or `PHONE`. |
| `email` | string | When `type` is `EMAIL` | A valid e-mail address. Must not be sent with `PHONE`. |
| `phone` | string | When `type` is `PHONE` | A valid phone number. Must not be sent with `EMAIL`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
    "channel": "PHONE",
    "maskedTarget": "+351*****678",
    "expiresIn": 300
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | The contact is already used by another account, or this account already has a verified one of that type. |
| 422 | `VALIDATION_ERROR` | Wrong combination of `type` and field. |
| 429 | `RATE_LIMIT_EXCEEDED` | Contact rate limiter (10 per 15 minutes) or the code cooldown. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Customers only (`403` for other roles). Rate limited to 10 requests per user in 15 minutes (`429`).
- A verified contact cannot be replaced: if the account already has a verified e-mail (or phone), the request fails with `409`.
- A contact already used by another account fails with `409`, unless that account never verified it (Customer accounts only). Such an unverified claim is removed when this Customer proves ownership in step 2.
- The same code cooldown and hourly code quota as sign-in apply to the target address (`429`).

**Side effects**

- Stores a verification session and sends the code by e-mail or SMS, in the Customer's preferred language. If sending fails, the session is removed and the error is returned.

**Frontend integration notes (recommendations)**

- Keep `authSessionId` for step 2 and show `maskedTarget`.
- Offer "send again" only after the cooldown.

Related Documentation: API Error Handling.

### Add a contact (step 2: verify code)

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/profile/me/contact/verify-otp` |
| **Purpose** | Completes adding the contact with the code the Customer received. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Profile › Add a contact (step 2: verify code) |

Confirms the code from *step 1*. The response is the updated profile.

**Request body**

```json
{
  "authSessionId": "3f6c1d2e-8a4b-4c7e-9d10-5b2a7e8f9c01",
  "otp": "123456"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `authSessionId` | UUID | Yes | From step 1. |
| `otp` | string | Yes | Exactly 6 digits. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Contact verified successfully",
  "data": {
    "id": "<uuid>",
    "email": "user@example.com",
    "phone": "+351912345678",
    "isEmailVerified": true,
    "isPhoneVerified": true,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "CUSTOMER",
    "countryCode": "PT",
    "avatar": null,
    "preferredLanguage": "pt",
    "profile": {
      "totalRides": 0,
      "averageRating": 0,
      "homeAddress": "Rua Augusta 100, Lisboa",
      "workAddress": "Av. da Liberdade 200, Lisboa",
      "emergencyContactNumber": "+351912345678"
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Verification session not found or expired. |
| 400 | `BAD_REQUEST` | Wrong or expired code. |
| 409 | `CONFLICT` | The contact was taken by another account meanwhile. |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many wrong codes / contact rate limiter. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Customers only. The session can be used only by the account that created it; another account gets `404`.
- An unknown or expired session answers `404`. A wrong code answers `400` and counts as an attempt; a code older than its lifetime answers `400` (see Authentication and Roles for the limits).
- The contact is saved and marked verified, and the sign-in (credentials) record is updated with it.
- If another account held the same contact without having verified it, that claim is removed. If it is taken meanwhile by a verified account, the request fails with `409`.

**Side effects**

- The response is the updated profile (same shape as *Get my profile*).

**Frontend integration notes (recommendations)**

- After success, refresh the profile and hide the add-contact option for that contact type.

Related Documentation: API Error Handling.

### List users

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/users` |
| **Purpose** | Lets Admins browse accounts, mainly Customers and Drivers, with account status. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `role` (CUSTOMER \| DRIVER, optional) - The filter accepts only these two roles (anything else is `422`). Without it the list contains **every role**.; `status` (ACTIVE \| SUSPENDED \| PENDING_VERIFICATION \| DEACTIVATED, optional) - Filter by account status.; `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Users › List users |

Paginated list of users. **`role` is optional. Without it the list contains every role**: Customers, Drivers, TVDE Operators, Fleet Managers, Admins and Super Admins. The `role` filter can select only `CUSTOMER` or `DRIVER`; there is no server-side filter for the other roles, so filter the unfiltered list by `role` on the client (the list is paginated). Each row includes the user's `fcmToken` (push token): treat it as sensitive and do not show or log it. The row `id` is the `userId` used by *Change a user's status* and the KYC user actions.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Users retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "users": [
      {
        "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
        "email": "driver@example.com",
        "role": "DRIVER",
        "status": "ACTIVE"
      }
    ]
  }
}
```

> **Note:** The base user columns are `id`, `email`, `phone`, `firstName`, `lastName`, `role`, `status` and `fcmToken`. A `driverProfile` (with a flat `vehicle`) or `customerProfile` block is added only when the request filters by `role=DRIVER` or `role=CUSTOMER`; an unfiltered list has neither.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `role` / `status` / paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Ordered by `id`, not by creation date.
- With `role=DRIVER` each row also has a `driverProfile` (KYC status, availability, rating and current vehicle); with `role=CUSTOMER`, a `customerProfile` (rides, rating, home address). Without `role` neither block is returned.
- Pagination uses `meta`.

**Frontend integration notes (recommendations)**

- Use `role` and `status` filters for the queues "Drivers to review" and "Suspended accounts".
- Never display or log `fcmToken`.

Related Documentation: API Error Handling.

### Change a user's status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/:userId/status` |
| **Purpose** | Suspends, deactivates or reactivates an account. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `userId` - the user id (UUID). A malformed id fails with `422`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Users › Change a user's status |

Suspends, deactivates or reactivates an account (`userId`). Suspending ends the user's access immediately. Reactivation (`ACTIVE`) only lifts a suspension/deactivation; approving a new account is a KYC decision. You cannot change your own status, and **only a SUPER_ADMIN can change another administrator**.

**Request body**

```json
{
  "status": "SUSPENDED",
  "reason": "Repeated policy violations"
}
```

- `status`: ACTIVE | SUSPENDED | DEACTIVATED. `reason` (optional, max 500).

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | Yes | `ACTIVE`, `SUSPENDED` or `DEACTIVATED`. |
| `reason` | string | No | Up to 500 characters. Included in the notification to the user. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User status updated successfully",
  "data": {
    "id": "a5b6c7d8-e9f0-4a1b-8c3d-4e5f60718293",
    "email": "driver@example.com",
    "role": "DRIVER",
    "status": "SUSPENDED"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Own account; target is an administrator and the caller is not a SUPER_ADMIN; last active SUPER_ADMIN. |
| 400 | `BAD_REQUEST` | Setting `ACTIVE` on an account that is not suspended or deactivated (for example one that is only pending): "Only a suspended or deactivated account can be reactivated here. Accounts waiting for verification are approved through KYC review." |
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | The user already has that status. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- You cannot change your own status (`403`). Your own account must be active (`403`).
- The target must not already have the requested status (`400`).
- `ACTIVE` is accepted only for a suspended or deactivated account (`400` otherwise). Accounts waiting for approval are approved through KYC review (see Driver and KYC).
- A Driver or Operator that is reactivated returns to the status it had before (usually `PENDING_VERIFICATION` or `ACTIVE`); the response shows the real status.
- Administrators are covered by *Change an administrator's status*.

**Side effects**

- `SUSPENDED` or `DEACTIVATED`: all sessions of the user are revoked; a Driver is switched offline (a running ride is not touched).
- The user receives a `SECURITY` notification (title "Account suspended", "Account deactivated" or "Account reactivated").

**Frontend integration notes (recommendations)**

- Ask for confirmation and a reason.
- Read the status from the response instead of assuming the requested one.

Related Documentation: API Error Handling.

### Invite an administrator

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/create` |
| **Purpose** | Creates a pending Admin account and sends the invitation e-mail. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Administrator invitations › Invite an administrator |

Creates a PENDING administrator and e-mails an invitation link (valid 24 hours). Admins are never self-registered. An ADMIN may invite `ADMIN`s; only a SUPER_ADMIN may invite another `SUPER_ADMIN`. Use an e-mail address that no account uses yet. The invitation token is only in the e-mail (in local development without e-mail delivery, check the server log).

**Request body**

```json
{
  "firstName": "Marta",
  "lastName": "Ferreira",
  "email": "new.admin@example.com",
  "role": "ADMIN"
}
```

- `role`: `ADMIN` (default) | `SUPER_ADMIN`.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `firstName` | string | Yes | Not empty, trimmed. |
| `lastName` | string | Yes | Not empty, trimmed. |
| `email` | string | Yes | A valid e-mail address, trimmed and lower-cased. |
| `role` | enum | No | `ADMIN` (default) or `SUPER_ADMIN`. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Admin invitation sent successfully",
  "data": {
    "user": {
      "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
      "email": "new.admin@example.com",
      "firstName": "Marta",
      "lastName": "Ferreira",
      "role": "ADMIN",
      "status": "PENDING_VERIFICATION",
      "isEmailVerified": false
    },
    "message": "Admin created. Invitation link sent to email."
  }
}
```

> **Note:** `user` is the sanitized user (same fields as the sign-in `user`).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Only a SUPER_ADMIN can create another SUPER_ADMIN. |
| 409 | `CONFLICT` | A user with this e-mail already exists. |
| 500 | `EMAIL_DELIVERY_FAILED` | The invitation e-mail could not be delivered. |
| 429 | `RATE_LIMIT_EXCEEDED` | Auth rate limiter. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Both Admins and Super Admins can invite an `ADMIN`. Only a Super Admin can invite a `SUPER_ADMIN` (`403`).
- The e-mail must not belong to an existing account (`409`).
- The new account is `PENDING_VERIFICATION` with no password. The link in the e-mail is valid for 24 hours and works once.

**Side effects**

- Creates the user and an admin profile, and e-mails the invitation (link to the Admin panel's `set-password` page). In production a delivery failure removes the invitation and returns `500 EMAIL_DELIVERY_FAILED`; outside production the account stays and the failure is only logged.

**Frontend integration notes (recommendations)**

- Keep the returned `user.id`: it is needed to change the administrator's status later.
- Show "Invitation sent" and a "Resend" action.

Related Documentation: API Error Handling.

### Resend an administrator invitation

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/resend-invite` |
| **Purpose** | Sends a fresh invitation link to an Admin who has not set a password yet. |
| **Used by** | All panels (public endpoint) |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Administrator invitations › Resend an administrator invitation |

Public. Answers `200` with the **same message** for every address (unknown, not an admin, already active, or pending), so it cannot be used to discover accounts. Only a pending admin without a password really receives an e-mail. Counts against the 60-second cooldown / 5 per hour limit for every address.

**Request body**

```json
{
  "email": "new.admin@example.com"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `email` | string | Yes | A valid e-mail address. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "If a pending administrator account exists for this email, an invitation has been sent.",
  "data": {
    "message": "If a pending administrator account exists for this email, an invitation has been sent."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 429 | `RATE_LIMIT_EXCEEDED` | Cooldown, hourly quota or auth limiter (same for every address). |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The answer is the same for every address, so the response never confirms an account. Only a pending Admin or Super Admin without a password receives an e-mail.
- Each call creates a new link; older links that were not used stay valid until they expire (Not verified).

**Side effects**

- Sends the invitation e-mail in the background. A delivery failure is logged and not reported.

**Frontend integration notes (recommendations)**

- Show the generic message as is. Do not say whether the account exists.

Related Documentation: API Error Handling.

### Accept invitation - set password

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/set-password` |
| **Purpose** | Lets the invited Admin choose a password and activate the account. |
| **Used by** | All panels (public endpoint) |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Administrator invitations › Accept invitation - set password |

The invited administrator opens the e-mail link and sets a password. Send the `token` from the e-mail link. The token is single-use. Afterwards sign in with `portal=admin`.

**Request body**

```json
{
  "token": "<token from the invitation e-mail>",
  "password": "N3w!Passw0rd#2"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `token` | string | Yes | The token from the invitation link (`token` query parameter), trimmed. |
| `password` | string | Yes | Must satisfy the password policy (see Authentication and Roles). |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Admin password set successfully",
  "data": {
    "message": "Password set successfully. You can now log in."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid or expired invitation token. |
| 422 | `VALIDATION_ERROR` | Weak password. |

**Business rules (backend)**

- The token is read and deleted in one step, so a link can be used once. An unknown, used or expired token, a deleted account, or an account that is no longer pending answers `400 BAD_REQUEST` ("Invalid or expired invitation link").
- An invitation never lifts a suspension or deactivation.

**Side effects**

- The account becomes `ACTIVE` with a verified e-mail, the password is stored, and all sessions of the account are revoked.

**Frontend integration notes (recommendations)**

- Read the token from the URL of the page, send it, then send the Admin to sign-in (`portal=admin`). The response contains no tokens.

Related Documentation: API Error Handling.

### Invite a Super Admin

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/create` |
| **Purpose** | Creates a pending Super Admin account. |
| **Used by** | Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 07 - Super Admin Panel › Super Admin only › Invite a Super Admin |

Same endpoint as *Invite an administrator* with `role: SUPER_ADMIN`. A SUPER_ADMIN receives `201`; an ADMIN receives `403 FORBIDDEN` ("Only a SUPER_ADMIN can create another SUPER_ADMIN").

**Request body**

```json
{
  "firstName": "Rui",
  "lastName": "Almeida",
  "email": "new.admin@example.com",
  "role": "SUPER_ADMIN"
}
```

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Admin invitation sent successfully",
  "data": {
    "user": {
      "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
      "role": "SUPER_ADMIN",
      "status": "PENDING_VERIFICATION"
    },
    "message": "Admin created. Invitation link sent to email."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The caller is an ADMIN, not a SUPER_ADMIN. |
| 409 | `CONFLICT` | E-mail already in use. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Same request as *Invite an administrator* with `role: SUPER_ADMIN`. Only a Super Admin can do it; an Admin receives `403 FORBIDDEN`.

**Frontend integration notes (recommendations)**

- Show the option only in the Super Admin panel.

Related Documentation: API Error Handling.

### Change an administrator's status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/:userId/status` |
| **Purpose** | Suspends, deactivates or reactivates an Admin or Super Admin. |
| **Used by** | Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `SUPER_ADMIN` |
| **Path parameters** | `userId` - the administrator's user id (UUID). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 07 - Super Admin Panel › Super Admin only › Change an administrator's status |

Same endpoint as *Change a user's status*, aimed at an **administrator** (use the `user.id` returned when the administrator was invited). An ADMIN caller gets `403 FORBIDDEN`. The last active SUPER_ADMIN cannot be suspended or deactivated.

**Request body**

```json
{
  "status": "SUSPENDED",
  "reason": "Left the company"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | Yes | `ACTIVE`, `SUSPENDED` or `DEACTIVATED`. |
| `reason` | string | No | Up to 500 characters. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User status updated successfully",
  "data": {
    "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
    "email": "new.admin@example.com",
    "role": "ADMIN",
    "status": "SUSPENDED"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Caller is not a SUPER_ADMIN; own account; last active SUPER_ADMIN. |
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Already in that status. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only a Super Admin may change an administrator (`403` for an Admin). The check uses the database role, not the token.
- The last active Super Admin cannot be suspended or deactivated (`403`).
- Other rules and effects are the same as *Change a user's status*.

**Frontend integration notes (recommendations)**

- Hide the action for an Admin and for the signed-in user's own row.

Related Documentation: API Error Handling.

## Admin Boundaries

| Action | Admin | Super Admin |
|---|---|---|
| List users | Yes | Yes |
| Change the status of a Customer, Driver, Operator or Fleet Manager | Yes | Yes |
| Change the status of an Admin or Super Admin | No (`403`) | Yes (not the last active Super Admin) |
| Change the own status | No (`403`) | No (`403`) |
| Invite an Admin | Yes | Yes |
| Invite a Super Admin | No (`403`) | Yes |

## Related Modules

- Authentication and Roles: sign-in, sessions, passwords and the invitation link target.
- Driver and KYC: Driver profile edit and account approval.
- Notifications: status-change notices and the push token.
- File Upload: avatars.

## Frontend Implementation Notes

- Treat `GET /profile/me` as the source of the signed-in user's data and refresh it after changes.
- After a suspension the user's next request answers `401`; the app must show the sign-in screen.
- Do not build "edit profile" screens for Operators, Fleet Managers or Admins: the backend refuses them with `400 PROFILE_UPDATE_FAILED`.
