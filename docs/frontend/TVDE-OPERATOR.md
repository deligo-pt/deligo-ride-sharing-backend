# TVDE Operator Panel

Postman folder: **04 - TVDE Operator Panel** (sign-in: *01 - Shared Authentication*, `portal=operator`).

## A. Overview

- **Purpose:** a TVDE Operator is the **licensed business** that owns drivers and vehicles. Today the panel covers sign-up and the onboarding/approval application.
- **Role:** `TVDE_OPERATOR`.
- **Capabilities available in the API:** sign-up/sign-in, the six-step onboarding application, shared APIs (profile, notifications, support, uploads).
- **Not available yet:** managing drivers, vehicles, Fleet Managers or earnings. There are no such endpoints.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | `POST /auth/operator/signup` (`{ email, password }`) -> `POST /auth/verify-otp` (`201`) |
| Resend code | `POST /auth/operator/resend-otp` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: operator` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: operator` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_operator`, **shared with Fleet Managers** (same portal).
- A new Operator account is `PENDING_VERIFICATION` and can use onboarding until an Admin approves it.

## C. API reference

### 1. Onboarding status

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/operator/onboarding/status` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 1. Onboarding status |

Returns the Operator record and which onboarding steps are complete. Sign in with the **operator** portal first. Run this between steps to see progress.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding status retrieved successfully",
  "data": {
    "operator": {
      "id": "<uuid>",
      "userId": "<uuid>",
      "status": "DRAFT",
      "tradingName": "Lisboa Rides Lda",
      "legalCompanyName": null,
      "imtLicenceNumber": "IMT-12345",
      "nif": "123456789",
      "contactEmail": null,
      "contactPhone": null,
      "latitude": null,
      "longitude": null,
      "street": null,
      "postalCode": null,
      "country": null,
      "accountHolderName": null,
      "iban": null,
      "photoUrl": null,
      "submittedAt": null,
      "documents": []
    },
    "completedSteps": {
      "business": true,
      "location": false,
      "bank": false,
      "documents": false,
      "submitted": false
    }
  }
}
```

> **Note:** `operator` is the full `TvdeOperator` row plus its current `documents`; column list beyond the ones shown requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | Operator profile not found. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 2. Save business details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/business` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 2. Save business details |

Saves the trading name, IMT licence number and NIF (both must be unique among Operators, so the request generates new sample values each time it runs). Allowed only while the application is editable (status `DRAFT` or `REJECTED`), otherwise `403`.

**Request body**

```json
{
  "tradingName": "Lisboa Rides Lda",
  "legalCompanyName": "Lisboa Rides, Lda.",
  "imtLicenceNumber": "IMT-12345",
  "nif": "123456789",
  "contactEmail": "contact@lisboarides.example",
  "contactPhone": "+351211234567"
}
```

- Required: `tradingName`, `imtLicenceNumber`, `nif`.
- Optional: `legalCompanyName`, `contactEmail` (e-mail or empty string), `contactPhone`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Business details updated successfully",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** The returned Operator record requires verification (`OperatorService.updateBusinessDetails`).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 409 | `CONFLICT` | An operator with this NIF / licence number already exists. |
| 422 | `VALIDATION_ERROR` | Missing required field. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 3. Save business location

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/location` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 3. Save business location |

Saves the registered business address and coordinates.

**Request body**

```json
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "street": "Rua Augusta 100",
  "city": "Lisboa",
  "district": "Lisboa",
  "state": "Lisboa",
  "postalCode": "1100-053",
  "country": "Portugal"
}
```

- Required: `latitude`, `longitude`, `street`, `postalCode`, `country`. Optional: `city`, `district`, `state`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Location details updated successfully",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** Returned record requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Coordinates out of range or missing address fields. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 4. Save bank details

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/bank` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 4. Save bank details |

Saves the payout account. The IBAN is normalised (spaces removed, upper-cased) and format-checked.

**Request body**

```json
{
  "accountHolderName": "Lisboa Rides Lda",
  "iban": "PT50 0002 0123 1234 5678 9015 4"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Bank details updated successfully",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** Returned record requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | Invalid IBAN format. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 5. Save documents

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/operator/onboarding/documents` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 5. Save documents |

Attaches uploaded documents. Every value must be a URL returned by the upload API (use `uploadFolder=fleet-documents`, upload first). At least one field is required; you may send them over several calls. For a quick test the same `uploadedFileUrl` is used for each.

**Request body**

```json
{
  "photoUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "imtLicenceCertificateUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "representativeIdFrontUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "representativeIdBackUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "proofOfRegisteredAddressUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "companyRegistrationCertificateUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "ibanProofUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg"
}
```

- All seven fields are optional individually, but at least one must be present.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents updated successfully",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** Returned record requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The onboarding profile cannot be modified in its current status. |
| 422 | `VALIDATION_ERROR` | No document sent, or a URL that is not from the upload API. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### 6. Submit for review

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/operator/onboarding/submit` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 04 - TVDE Operator Panel › Onboarding (run in order 1-6) › 6. Submit for review |

Signs and submits the application for Admin review. All steps must be complete (check *1. Onboarding status*). `signatureUrl` is an uploaded image. After submission an Admin approves it in the Admin panel (*KYC review*).

**Request body**

```json
{
  "signerType": "MYSELF",
  "signatureUrl": "https://storage.example.com/deligo/kyc-documents/1733000000000-license.jpg",
  "termsAccepted": true,
  "privacyAccepted": true
}
```

- `signerType`: `MYSELF` | `AUTHORIZED_REPRESENTATIVE` (then `representativeName` is required; `representativeIdNumber` optional).
- `termsAccepted` and `privacyAccepted` must be literally `true`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding submitted for review",
  "data": "<shape requires verification - see note below>"
}
```

> **Note:** Returned record requires verification.

**Error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The application is incomplete (a step is missing). |
| 403 | `FORBIDDEN` | Already submitted / not editable. |
| 422 | `VALIDATION_ERROR` | Terms not accepted, or representative name missing. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that an Operator can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
| Reviews about me | `GET` | `/api/v1/reviews/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#reviews-about-me) |
| Add an emergency contact | `POST` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-an-emergency-contact) |
| List my emergency contacts | `GET` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-emergency-contacts) |
| Create a support ticket | `POST` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#create-a-support-ticket) |
| List support tickets | `GET` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-support-tickets) |
| Add a message to a ticket | `POST` | `/api/v1/support/tickets/:id/messages` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-a-message-to-a-ticket) |
| List my notifications | `GET` | `/api/v1/notifications` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-notifications) |
| Mark all notifications as read | `PATCH` | `/api/v1/notifications/read-all` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-all-notifications-as-read) |
| Mark one notification as read | `PATCH` | `/api/v1/notifications/:id/read` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-one-notification-as-read) |
| Upload a single file | `POST` | `/api/v1/upload` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-a-single-file) |
| Upload several files | `POST` | `/api/v1/upload/multiple` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-several-files) |
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | `POST` | `/api/v1/auth/verify-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#verify-code---customer-sign-insign-up-and-driveroperator-sign-up) |
| Operator - Sign up (step 1: send code) | `POST` | `/api/v1/auth/operator/signup` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#operator---sign-up-step-1-send-code) |
| Operator - Resend sign-up code | `POST` | `/api/v1/auth/operator/resend-otp` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#operator---resend-sign-up-code) |
| Login - Driver / Operator / Fleet Manager / Admin | `POST` | `/api/v1/auth/login` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#login---driver--operator--fleet-manager--admin) |
| Forgot password - request reset code | `POST` | `/api/v1/auth/forgot-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#forgot-password---request-reset-code) |
| Reset password - set a new password with the code | `POST` | `/api/v1/auth/reset-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#reset-password---set-a-new-password-with-the-code) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflow: the onboarding wizard

1. `GET /operator/onboarding/status` -> `data.completedSteps` (`business`, `location`, `bank`, `documents`, `submitted`). Open the wizard at the first incomplete step.
2. `PATCH /operator/onboarding/business`, `/location`, `/bank`: each saves one step and can be repeated.
3. Documents: upload each file (`POST /upload`, folder `fleet-documents`), then `PATCH /operator/onboarding/documents` with the URLs (any subset per call; at least one).
4. `POST /operator/onboarding/submit` with the signature image URL and the two acceptances. The application leaves the editable state.
5. Show the status from `data.operator.status`: `DRAFT` (editable) -> `SUBMITTED` -> `UNDER_REVIEW` -> `APPROVED`; or `REJECTED` (editable again), `SUSPENDED`, `DEACTIVATED`.

An Admin approves or rejects the application (Admin panel > *Approve / Reject a Driver / Operator*).

## E. Permission restrictions

- **Operator ownership:** every onboarding route works on **the signed-in Operator's own record** - there is no Operator id in any URL or body, so one Operator can never read or edit another's data.
- The application is editable only while its status is `DRAFT` or `REJECTED` (otherwise `403`).
- Operator onboarding routes are `TVDE_OPERATOR`-only: a Fleet Manager, Driver or Admin gets `403`.
- Vehicles can be attached to an Operator only when it is `APPROVED`.
- NIF and IMT licence number must be unique across Operators (`409`).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: operator` on login / forgot / reset.
- **Validation:** `iban` is normalised (spaces removed, upper-cased) and format-checked; latitude/longitude ranges; `termsAccepted` and `privacyAccepted` must be exactly `true`; `representativeName` required when `signerType` is `AUTHORIZED_REPRESENTATIVE`.
- **Files:** URLs only, from our storage; JPEG/PNG/WEBP/PDF up to 10 MB.
- **Deprecated:** the old `/fleet/onboarding/*` routes forward to these with renamed fields and a `Deprecation` header. Do not use them in new code.
- **Common mistakes:** expecting a business dashboard API (none yet); submitting before every step is complete; assuming a Fleet Manager can use these routes; sharing a browser profile between an Operator and a Fleet Manager session (same cookie).
