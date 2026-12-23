# Driver App: Profile and Account

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The Driver has two useful profile views:

- `GET /profile/me` — the common user + driver profile view.
- `GET /drivers/me` — the operational dashboard: Driver profile, assigned vehicle, legacy document
  row and user summary.

Use `/profile/me` for profile editing and `/drivers/me` for the dashboard.

## 1. Read the profile

### `GET /api/v1/profile/me`

`200` for a Driver:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "6f8ad65e-9006-45b5-b333-aa79272adf38",
    "email": "driver@example.com",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": "Ana",
    "lastName": "Silva",
    "role": "DRIVER",
    "countryCode": "PT",
    "avatar": "https://files.example.com/avatars/ana.jpg",
    "preferredLanguage": "en",
    "referralCode": "DLBY2A34",
    "profile": {
      "licenseNumber": null,
      "totalRides": 0,
      "averageRating": 5,
      "isAvailable": false,
      "currentLatitude": null,
      "currentLongitude": null
    }
  }
}
```

| Driver profile field | Meaning |
|---|---|
| `licenseNumber` | Legacy/operational licence number; not the same as the registration document |
| `totalRides` | Completed rides |
| `averageRating` | Rating average |
| `isAvailable` | Whether the Driver is currently online |
| `currentLatitude`, `currentLongitude` | Last reported coordinates |

The common user fields are the same as every role: `id`, `email`, `phone`, verification flags,
names, `role`, `countryCode`, `avatar`, `preferredLanguage`.

### `GET /api/v1/drivers/me`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver dashboard retrieved successfully",
  "data": {
    "profile": {
      "id": "d1...",
      "userId": "u1...",
      "licenseNumber": null,
      "licenseExpiresAt": null,
      "totalRides": 0,
      "totalReviews": 0,
      "averageRating": 5,
      "kycStatus": "UNDER_REVIEW",
      "isAvailable": false,
      "currentLatitude": null,
      "currentLongitude": null,
      "dateOfBirth": "1990-05-20T00:00:00.000Z",
      "nationality": "PT",
      "nif": "123456789",
      "imtDriverRegistrationNumber": "IMT-12345",
      "user": {
        "id": "u1...",
        "firstName": "Ana",
        "lastName": "Silva",
        "email": "driver@example.com",
        "phone": null,
        "status": "PENDING_VERIFICATION"
      },
      "vehicle": null,
      "document": {
        "id": "legacy-doc-1",
        "drivingLicenseUrl": "private-document:f1...",
        "drivingLicenseExpiresAt": "2031-12-31T00:00:00.000Z",
        "nationalIdUrl": null,
        "driverSelfieUrl": null,
        "proofOfAddressUrl": null,
        "taxIdUrl": null,
        "verificationStatus": "PENDING",
        "reviewNote": null,
        "rejectionReason": null,
        "reviewedAt": null
      }
    }
  }
}
```

`profile.vehicle` is the current `ACTIVE` assignment's vehicle, or `null`. `document` is the old
legacy `DriverDocument` row; new versions are under `/driver-documents`.

The `private-document:<fileId>` marker is not a URL. Strip the prefix and request a private download
link for that file id.

### `GET /api/v1/drivers/me/history`

Query: `page` (default 1), `limit` (default 10, max 100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Trip history retrieved successfully",
  "data": {
    "items": [
      {
        "id": "ride1...",
        "status": "COMPLETED",
        "pickupAddress": "Rua Augusta 1",
        "dropoffAddress": "Av. da Liberdade 10",
        "distanceKm": 3.4,
        "durationMinutes": 14,
        "estimatedFare": 9.5,
        "finalFare": 10.2,
        "vehicleType": "Sedan",
        "vehicleClass": "COMFORT",
        "cancellationReason": null,
        "requestedAt": "2026-12-09T09:00:00.000Z",
        "completedAt": "2026-12-09T09:20:00.000Z",
        "cancelledAt": null,
        "customer": {
          "firstName": "Maria",
          "lastName": "Costa",
          "averageRating": 5
        }
      }
    ],
    "pagination": {
      "total": 1,
      "page": 1,
      "limit": 10,
      "totalPages": 1,
      "hasNextPage": false,
      "hasPrevPage": false
    }
  }
}
```

Pagination is under `data.pagination`, not `meta`.

## 2. Update the profile

### `PATCH /api/v1/profile/me`

The Driver schema accepts only these fields:

```json
{
  "firstName": "Ana",
  "lastName": "Silva",
  "isAvailable": true,
  "currentLatitude": 38.7223,
  "currentLongitude": -9.1393
}
```

| Field | Rule |
|---|---|
| `firstName`, `lastName` | Text, at least 1 character |
| `isAvailable` | Boolean; going online runs the eligibility check |
| `currentLatitude` | Number |
| `currentLongitude` | Number |
| `phone` | **Rejected** with `422`, even when `null` |
| `avatar`, `countryCode`, `preferredLanguage`, addresses | Not accepted by the Driver schema |

The names and the coordinates are saved; the availability change is a separate eligibility-gated
action.

**The legal name is locked once the registration is submitted.** A changed `firstName` or `lastName`
is then `409 DRIVER_PROFILE_FIELD_LOCKED` and nothing is saved; sending the stored value is accepted.
Show the names read-only from submission on. See
[name lock and identity lock](../02-registration-and-approval/driver-app-registration-from-signup-to-approval.md#10-name-lock-and-identity-lock).

### Going online

`PATCH /api/v1/profile/me` with `{ "isAvailable": true }`:

- Checks eligibility first. A refusal changes nothing and returns `403 DRIVER_NOT_ELIGIBLE` with
  reason codes in `errorSources[].path`.
- Going offline is always allowed.
- Going online is not a plain profile flag. Do not set it optimistically.

`GET /api/v1/drivers/me/eligibility` is the authoritative check. Use `eligible` for the button.

### Coordinates

`PATCH /api/v1/profile/me` with `currentLatitude`/`currentLongitude` updates the Driver profile, but
live dispatch location is also updated by `PATCH /api/v1/rides/location` and the Socket.IO
`driver_location_update` event. Use the ride/location endpoints for live tracking; use the profile
route for a saved last position.

## 3. Driver account status

This table is the **user** (sign-in) status. The separate Driver account status, with
self-deactivation, is in [Driver account lifecycle](driver-account-lifecycle.md).

| Status | Sign-in | Onboarding |
|---|---|---|
| `PENDING_VERIFICATION` | Allowed | Registration and document endpoints work |
| `ACTIVE` | Allowed | Approved |
| `SUSPENDED` | `403` | No |
| `DEACTIVATED` | `403` | No |

A Driver whose KYC is rejected or suspended is moved to `PENDING_VERIFICATION` or `SUSPENDED`; all
sessions are ended. After a rejection the Driver signs in again, corrects documents and resubmits.
After a suspension only an Admin unblock can restore access.

A Driver with a ride `IN_PROGRESS` is not interrupted by an account status change; the ride finishes,
then the Driver stays offline. A ride that has not started is released to another Driver.

## 4. Push FID

`PATCH /api/v1/users/fid` with `{ "fid": "..." }`. Register after sign-in and on every app launch.
See [push device registration](../12-notifications-and-communications/shared-push-device-tokens.md).

## 5. Errors

| Status | `code` | Cause | What to do |
|---|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token | Refresh once, then sign in |
| `403` | `FORBIDDEN` | Suspended/deactivated | Show message |
| `403` | `DRIVER_NOT_ELIGIBLE` | Going online while not eligible | Show reason codes; open eligibility screen |
| `404` | `NOT_FOUND` | No Driver profile | Complete sign-up/contact support |
| `422` | `VALIDATION_ERROR` | `phone` sent, bad field, non-number coordinates | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests | Wait |
