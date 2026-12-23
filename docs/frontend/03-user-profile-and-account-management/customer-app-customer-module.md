# Customer App: the `/customers/me` Module

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

`/customers/me/*` holds what belongs to the Customer profile: names, saved addresses, preferences,
emergency contacts and the profile's own status. Email, phone, password and avatar stay on the
[profile and auth routes](customer-app-profile-and-account.md).

## 1. Access and versioning

- `CUSTOMER` role only.
- Reads work while the Customer profile is `ACTIVE`, `SUSPENDED` or `DEACTIVATED`. Changes need
  `ACTIVE`: otherwise `403 CUSTOMER_NOT_ACTIVE`. (A suspended **user** account cannot call these at
  all: `401`.)
- `404 CUSTOMER_NOT_FOUND`: no Customer profile. `410 CUSTOMER_ANONYMIZED`: erased.
- The profile and preferences carry a `version`. Send back the one you read; if it is stale you get
  `409 CUSTOMER_VERSION_CONFLICT`: reload and let the user retry.
- Request bodies are strict: unknown fields are refused. A bad body is `422` with
  `errorSources[] = { path, message: "Invalid value" }`.

## 2. Profile

### `GET /api/v1/customers/me`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved",
  "data": {
    "customerId": "c1...",
    "customerReference": "C-3F8A1C0B",
    "accountStatus": "ACTIVE",
    "firstName": "Maria",
    "lastName": "Costa",
    "profileComplete": true,
    "createdAt": "2026-12-10T09:00:00.000Z",
    "version": 2
  }
}
```

### `PATCH /api/v1/customers/me`

```json
{ "firstName": "Maria", "lastName": "Costa", "version": 2 }
```

At least one name. Each 1–80: letters, spaces, apostrophes and hyphens. Returns the profile.

### `GET /api/v1/customers/me/readiness`

`data`: `{ customerId, canBook, accountStatus, reasons[], missingProfileFields[] }`. `reasons` can hold
`CUSTOMER_NOT_ACTIVE`, `USER_NOT_ACTIVE`, `PROFILE_INCOMPLETE`, `PHONE_NOT_VERIFIED`. Use it to prompt
the user before booking. Today ride creation itself enforces only the account status.

## 3. Saved addresses

| Method | Path | Result |
|---|---|---|
| GET | `/api/v1/customers/me/addresses` | List, default first |
| POST | `/api/v1/customers/me/addresses` | `201` |
| GET | `/api/v1/customers/me/addresses/:addressId` | One address |
| PATCH | `/api/v1/customers/me/addresses/:addressId` | Partial update |
| DELETE | `/api/v1/customers/me/addresses/:addressId` | `204`, no body |
| POST | `/api/v1/customers/me/addresses/:addressId/default` | Make default |

Create:

```json
{
  "labelType": "FAVORITE",
  "label": "Gym",
  "formattedAddress": "Rua Augusta 10, Lisboa",
  "locality": "Lisboa",
  "postalCode": "1100-053",
  "countryCode": "PT",
  "latitude": 38.71,
  "longitude": -9.137,
  "makeDefault": false
}
```

| Field | Rule |
|---|---|
| `labelType` | `HOME`, `WORK`, `FAVORITE`; one Home and one Work |
| `label` | 1–40. Required for `FAVORITE`, refused for Home and Work |
| `formattedAddress` | 1–300 |
| `latitude`, `longitude` | Required |
| `locality`, `placeReference`, `additionalInfo` | Optional (max 100, 255, 200) |
| `postalCode` | Optional, `NNNN-NNN` |
| `countryCode` | Optional, only `PT` |
| `makeDefault` | Create only |

The address object adds `addressId`, `isDefault` and `createdAt` to these fields.

| Status | `code` |
|---|---|
| `404` | `CUSTOMER_ADDRESS_NOT_FOUND` |
| `409` | `CUSTOMER_ADDRESS_LIMIT_REACHED` (platform limit, default 10) |
| `409` | `CUSTOMER_ADDRESS_LABEL_CONFLICT` (second Home or Work) |
| `409` | `CUSTOMER_ADDRESS_DUPLICATE` (same favorite) |
| `422` | `CUSTOMER_ADDRESS_INVALID_COORDINATES`, `CUSTOMER_ADDRESS_POSTAL_CODE_INVALID`, `CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION`, `CUSTOMER_PROFILE_INVALID` |

## 4. Preferences

### `GET /api/v1/customers/me/preferences`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Preferences retrieved",
  "data": {
    "language": "pt-PT",
    "accessibilityNeeds": [],
    "preferredVehicleCategory": null,
    "receiptDelivery": "EMAIL",
    "defaultRideInstructions": null,
    "version": 0
  }
}
```

### `PATCH /api/v1/customers/me/preferences`

Send only what changes; `version` is optional.

| Field | Rule |
|---|---|
| `language` | `pt-PT` or `en` |
| `preferredVehicleCategory` | 1–50 or `null` |
| `receiptDelivery` | `EMAIL`, `IN_APP_ONLY` |
| `defaultRideInstructions` | Max 200 or `null` |
| `accessibilityNeeds` | Only `[]` for now. A non-empty list is `403 CUSTOMER_ACCESSIBILITY_CONSENT_REQUIRED`: do not offer the input yet |

Other invalid values are `422 CUSTOMER_PREFERENCE_INVALID` or `CUSTOMER_LANGUAGE_UNSUPPORTED`.

## 5. Emergency contacts

`/api/v1/customers/me/emergency-contacts`, documented in
[safety and support](../11-safety-and-support/customer-app-safety-and-support.md#1-emergency-contacts).

## 6. Deactivate and reactivate

Self-deactivation is a platform setting that is **off by default**. While off, deactivating answers
`403 CUSTOMER_DEACTIVATION_UNAVAILABLE`, so show the screen only when the platform has turned it on.
This closes the Customer profile, not the user account.

### `GET /api/v1/customers/me/deactivation-check`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Deactivation checked",
  "data": {
    "canDeactivate": false,
    "obligations": [
      {
        "module": "rides",
        "code": "ACTIVE_RIDE",
        "severity": "BLOCKING",
        "resolution": "WAIT",
        "referenceId": "r1..."
      }
    ]
  }
}
```

`code`: `ACTIVE_RIDE`, `SCHEDULED_RIDE`, `WALLET_BALANCE_NONZERO`, `PARTICIPANT_UNAVAILABLE`.
`severity`: `BLOCKING` or `ADVISORY`. `resolution`: `WAIT`, `CUSTOMER_ACTION`, `ADMIN_ACTION`.

### `POST /api/v1/customers/me/deactivate`

```json
{ "reasonCode": "NO_LONGER_NEEDED", "version": 2 }
```

`reasonCode` optional: `NO_LONGER_NEEDED`, `PRIVACY_CONCERN`, `OTHER`. Do not send
`deactivateAccount: true` (`403 CUSTOMER_OPERATION_NOT_ALLOWED`). Returns the profile. A blocker is
`409 CUSTOMER_DEACTIVATION_BLOCKED`, with the obligation code in `errorSources[].path`.

### `POST /api/v1/customers/me/reactivate`

```json
{ "version": 3 }
```

Only for a profile the Customer deactivated themselves, while the user account is active; otherwise
`403 CUSTOMER_REACTIVATION_NOT_ALLOWED`. A wrong current status is
`409 CUSTOMER_STATUS_TRANSITION_INVALID`.
