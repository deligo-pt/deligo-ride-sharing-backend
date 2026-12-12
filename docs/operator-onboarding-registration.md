# TVDE Operator Panel: Sign-up and Onboarding

For the Operator panel developer. All paths start with `/api/v1`. Headers, tokens, the response envelope and common errors are in [shared-auth-and-errors.md](shared-auth-and-errors.md).

## 0. The whole flow

1. Sign up and verify the code. The Operator starts as `DRAFT`.
2. Save business details, location, bank details and documents, in any order.
3. Sign and submit.
4. An Admin approves or rejects. If rejected, fix and submit again.

## 1. Sign up and sign in

| Step | Method and path | Body |
|---|---|---|
| Sign up | `POST /auth/operator/signup` | `{ email, password, referralCode? }` |
| Verify | `POST /auth/operator/verify-otp` | `{ authSessionId, email, otp }` |
| Resend code | `POST /auth/operator/resend-otp` | `{ authSessionId }` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: operator` | `{ email, password, rememberMe? }` |
| Forgot password | `POST /auth/forgot-password` + header | `{ email }` |
| Reset password | `POST /auth/reset-password` + header | `{ resetSessionId, otp, password }` |

Sign-up returns `data.authSessionId`. Verify returns `201` with `data.user` (`role: "TVDE_OPERATOR"`, `status: "PENDING_VERIFICATION"`) and `data.tokens`; the account can complete onboarding in that state.

Local testing: when the server runs with `NODE_ENV=development`, a sign-up e-mail ending in `@deligo.test` always uses the code **`123456`** and no real e-mail is sent. Other addresses get a random code.

Errors: `409` e-mail already registered; `400` wrong or expired code (`meta.attemptsRemaining`); `404` session expired; `401` wrong credentials; `403` wrong portal, suspended or deactivated.

The old `/auth/fleet-manager/signup`, `verify-otp` and `resend-otp` routes are deprecated aliases that create an **Operator**.

## 2. Application status

| `operator.status` | Meaning | Can edit |
|---|---|---|
| `DRAFT` | Being filled in | Yes |
| `SUBMITTED`, `UNDER_REVIEW` | Waiting for the Admin | No |
| `APPROVED` | Account is `ACTIVE` | No |
| `REJECTED` | See `operator.rejectionReason` | Yes |
| `SUSPENDED`, `DEACTIVATED` | Blocked; sessions end | No |

Saving or submitting while not editable is `403 FORBIDDEN` ("Onboarding profile cannot be modified in its current status").

## 3. Onboarding

All need a `TVDE_OPERATOR` access token.

### `GET /operator/onboarding/status`

`data.operator` is the whole record, including `status`, `rejectionReason` and `documents[]` (current versions: `type`, `fileUrl`, `version`, `status`, `expiresAt`, `rejectionReason`). `data.completedSteps` has booleans `business`, `location`, `bank`, `documents`, `submitted`. `business` covers the trading name, IMT licence number and NIF; the IMT expiry date is recorded separately and is not part of that flag.

### Business, location, bank

Each save replaces that step: **an optional field you leave out is cleared.**

`PATCH /operator/onboarding/business`

| Field | Rule |
|---|---|
| `tradingName` | Required |
| `imtLicenceNumber` | Required, unique |
| `nif` | Required, unique (format is not checked) |
| `legalCompanyName`, `contactPhone` | Optional |
| `contactEmail` | Optional e-mail |

`409 CONFLICT` for a licence number or NIF used by another Operator.

`PATCH /operator/onboarding/location`

| Field | Rule |
|---|---|
| `latitude`, `longitude` | Required **numbers** |
| `street`, `postalCode`, `country` | Required |
| `city`, `district`, `state` | Optional |

`PATCH /operator/onboarding/bank`

| Field | Rule |
|---|---|
| `accountHolderName` | Required |
| `iban` | Required. Spaces are removed and letters upper-cased |

### Documents

First upload each file with `POST /upload` (folder `fleet-documents`), then send the returned URLs. These files are **public to anyone with the URL**.

`PATCH /operator/onboarding/documents` takes any subset, at least one field:

| URL field | Expiry field (optional) |
|---|---|
| `photoUrl` (Operator photo) | none |
| `imtLicenceCertificateUrl` | none: the Admin records it. Sending one is `422` |
| `representativeIdFrontUrl` | `representativeIdFrontExpiresAt` |
| `representativeIdBackUrl` | `representativeIdBackExpiresAt` |
| `proofOfRegisteredAddressUrl` | `proofOfRegisteredAddressExpiresAt` |
| `companyRegistrationCertificateUrl` | `companyRegistrationCertificateExpiresAt` |
| `ibanProofUrl` | `ibanProofExpiresAt` |

- Expiry values are ISO UTC datetimes (`2030-12-31T00:00:00Z`).
- A new file creates a new version. Send its expiry again, or it is empty.
- An expiry alone updates the existing document; `400` if there is none yet.
- `data` is the Operator with its current `documents[]`.

### `POST /operator/onboarding/submit`

```json
{
  "signerType": "AUTHORIZED_REPRESENTATIVE",
  "representativeName": "Maria Costa",
  "representativeIdNumber": "12345678",
  "signatureUrl": "<url from POST /upload>",
  "termsAccepted": true,
  "privacyAccepted": true
}
```

- `signerType`: `MYSELF` or `AUTHORIZED_REPRESENTATIVE`. `representativeName` is required for the second.
- Both acceptances must be `true`.
- Required beforehand: `tradingName`, `imtLicenceNumber`, `nif`, `latitude`, `longitude`, `street`, `postalCode`, `country`, `accountHolderName`, `iban`, `photoUrl` and all six documents.
- `licenceExpiresAt` is **not** required to submit. The Admin can record it with `PATCH /kyc/operators/:userId/licence-expiry`; an `APPROVED` Operator can request a renewal with `PATCH /operator/licence` (202; the date applies only after an Admin approves it at `PATCH /kyc/operators/licence-renewals/:requestId/review`). If a value is present, it must be in the future and after `licenceIssuedAt`.

`200`: the Operator with `status: "SUBMITTED"`. Missing items give `400 BAD_REQUEST` with the field names in `message`.

## 4. The decision

| Result | What the panel sees |
|---|---|
| Approved | Notification "KYC Approved"; `status: "APPROVED"`, account `ACTIVE` |
| Rejected | Notification "KYC Rejected"; `status: "REJECTED"`, `rejectionReason`. The Operator stays signed in: edit, then submit again |
| Blocked | All sessions end; sign-in is `403` |

## 5. Not available yet

- **Fleet Managers:** no API creates one. An existing one signs in with `X-Auth-Portal: operator` and needs an active membership, otherwise `403`. They cannot use the onboarding routes.
- No API invites Drivers, associates a Driver with an Operator, assigns vehicles to Drivers, or lists an Operator's Drivers.
- The old `/fleet/onboarding/*` routes are deprecated aliases with different field names. Use `/operator/onboarding/*`.
