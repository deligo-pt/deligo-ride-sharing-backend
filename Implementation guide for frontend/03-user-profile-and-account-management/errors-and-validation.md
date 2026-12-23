# Profile and Account: Errors and Validation

## 1. `PATCH /api/v1/profile/me`

### Customer schema

| Field | Required | Rule |
|---|---|---|
| `firstName`, `lastName` | No | Text, at least 1 character |
| `avatar` | No | URL from `POST /upload` with `folder=avatars` |
| `countryCode` | No | ISO 3166-1 alpha-2, any case |
| `preferredLanguage` | No | `en` or `pt`, any case |
| `homeAddress`, `workAddress` | No | Place object (`formattedAddress`, `latitude`, `longitude` required), `null` or `""`. A changed plain string is `400 PROFILE_ADDRESS_COORDINATES_REQUIRED` |
| `emergencyContactNumber` | No | Text |
| `phone` | No | Always rejected (`422`) |
| `email` | No | Unknown field, silently ignored |
| Unknown fields | No | Silently dropped |

### Driver schema

| Field | Required | Rule |
|---|---|---|
| `firstName`, `lastName` | No | Text, at least 1 character. A change after the registration is submitted is `409 DRIVER_PROFILE_FIELD_LOCKED` |
| `isAvailable` | No | Boolean; eligibility-gated when `true` |
| `currentLatitude`, `currentLongitude` | No | Numbers |
| `phone` | No | Always rejected (`422`) |
| `avatar`, `countryCode`, `preferredLanguage`, addresses | No | Not accepted by the Driver schema |

### Role restriction

`PATCH /profile/me` supports only `CUSTOMER` and `DRIVER`. `ADMIN`, `SUPER_ADMIN`,
`TVDE_OPERATOR` and `FLEET_MANAGER` get:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Profile update is not supported for this role.",
  "code": "PROFILE_UPDATE_FAILED",
  "errorSources": [{ "path": "", "message": "Profile update is not supported for this role." }]
}
```

## 2. `PATCH /api/v1/users/:userId/status`

Body:

| Field | Required | Rule |
|---|---|---|
| `status` | Yes | `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `reason` | No | Max 500 characters |

Business rules:

- You cannot change your own status.
- An `ADMIN` cannot change another administrator's status.
- The last active `SUPER_ADMIN` cannot be suspended or deactivated.
- `ACTIVE` only lifts a suspension or deactivation.
- Setting the same status is `400`.
- A non-active status revokes all sessions.
- A Driver leaving `ACTIVE` is switched offline.

## 3. KYC block/unblock

| Rule | Result |
|---|---|
| Role is not `DRIVER` or `TVDE_OPERATOR` | `400 BAD_REQUEST` |
| Blocking yourself | `403 FORBIDDEN` |
| Blocking an already blocked account | `400 BAD_REQUEST` |
| Unblocking a non-blocked account | `400 BAD_REQUEST` |
| Unknown user | `404 NOT_FOUND` |
| Restoration state unknown | `200` with `reconciliationRequired: true` and `note` |

## 4. Push FID

`PATCH /api/v1/users/fid`

| Field | Required | Rule |
|---|---|---|
| `fid` | Yes | 1 to 64 characters of `A-Z a-z 0-9 _ -`; no other field is accepted |

See [push device registration](../12-notifications-and-communications/shared-push-device-tokens.md).

## 5. Error table

| Status | `code` | Cause | Frontend handling |
|---|---|---|---|
| `400` | `BAD_REQUEST` | Invalid status transition, already in status, pending -> ACTIVE, bad block/unblock | Show `message` |
| `401` | `UNAUTHORIZED` | Missing/expired/revoked token | Refresh once, then sign in |
| `403` | `FORBIDDEN` | Suspended/deactivated, wrong role, self-change, Admin restriction | Do not refresh; show message |
| `404` | `NOT_FOUND`, `PROFILE_NOT_FOUND` | User/profile/session missing | Reload or contact support |
| `409` | `CONFLICT` | Concurrent change or state conflict | Reload |
| `422` | `VALIDATION_ERROR` | Field rule failure | Map `errorSources[].path` |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests | Wait |

## 6. UI mapping

| Error path | Screen |
|---|---|
| `firstName`, `lastName` | Profile name fields |
| `avatar` | Avatar upload |
| `countryCode` | Country selector |
| `preferredLanguage` | Language selector |
| `isAvailable` | Online toggle |
| `currentLatitude`, `currentLongitude` | Location field |
| `status`, `reason` | Admin status dialog |
| `fid` | Device registration |
| `""` | General banner |
