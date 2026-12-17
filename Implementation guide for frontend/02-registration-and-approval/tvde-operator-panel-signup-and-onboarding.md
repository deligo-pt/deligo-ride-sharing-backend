# TVDE Operator Panel: Sign-up and Onboarding

For the Operator panel developer. All paths start with `/api/v1`. Shared headers, cookies and errors
are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

An Operator is a licensed TVDE business. The `TVDE_OPERATOR` user signs up with email + password,
verifies the email code, completes onboarding, signs, submits, and waits for an Admin decision.

A Fleet Manager is different: no self-service sign-up and no onboarding. See
[operator-and-fleet-manager-authentication.md](../01-authentication-and-sessions/operator-and-fleet-manager-authentication.md).

## 1. The whole flow

```text
1. Sign up and verify the email code. The Operator starts as DRAFT.
2. Save business details, location, bank details and documents, in any order.
3. Sign and submit.
4. An Admin approves or rejects.
5. If rejected, fix and submit again.
6. Once approved, request IMT licence renewals; an Admin approves them.
```

## 2. Sign up and sign in

| Step | Method and path | Body |
|---|---|---|
| Sign up | `POST /api/v1/auth/operator/signup` | `{ email, password, referralCode? }` |
| Verify | `POST /api/v1/auth/operator/verify-otp` | `{ authSessionId, email, otp }` |
| Resend | `POST /api/v1/auth/operator/resend-otp` | `{ authSessionId }` |
| Sign in | `POST /api/v1/auth/operator/login` | `{ email, password, rememberMe? }` |
| Forgot | `POST /api/v1/auth/operator/forget-password` | `{ email }` |
| Reset | `POST /api/v1/auth/operator/reset-password` | `{ resetSessionId, otp, password }` |

Verify returns `201` with `data.user` (`role: "TVDE_OPERATOR"`, `status: "PENDING_VERIFICATION"`)
and `data.tokens`. The Operator can complete onboarding in that state. The API also creates a
`TvdeOperator` profile with `status: "DRAFT"`.

The shared login is `POST /api/v1/auth/login` with `X-Auth-Portal: operator`.

Local testing: with `NODE_ENV=development`, any `@deligo.test` email uses `123456` and sends no real
email.

## 3. Operator status

| `operator.status` | Meaning | Can edit onboarding? |
|---|---|---|
| `DRAFT` | Being filled in | Yes |
| `SUBMITTED` | Waiting for Admin | No |
| `UNDER_REVIEW` | Admin is reviewing | No |
| `APPROVED` | Account is `ACTIVE` | No |
| `REJECTED` | See `operator.rejectionReason` | Yes |
| `SUSPENDED` | Blocked; sessions ended | No |
| `DEACTIVATED` | Blocked; sessions ended | No |

Saving or submitting while not editable is `403 FORBIDDEN`:
`Onboarding profile cannot be modified in its current status`.

## 4. Read onboarding status

### `GET /api/v1/operator/onboarding/status`

Requires a `TVDE_OPERATOR` Bearer token.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding status retrieved successfully",
  "data": {
    "operator": {
      "id": "o9b8...",
      "userId": "u4...",
      "tradingName": "Deligo Urban",
      "legalCompanyName": "Deligo Urban Lda",
      "imtLicenceNumber": "IMT-12345",
      "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
      "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
      "nif": "123456789",
      "contactEmail": "ops@deligo.test",
      "contactPhone": "+351912345678",
      "photoUrl": "https://files.example.com/fleet-documents/operator.jpg",
      "latitude": 38.7223,
      "longitude": -9.1393,
      "street": "Rua Augusta 1",
      "city": "Lisboa",
      "district": "Lisboa",
      "state": null,
      "postalCode": "1100-053",
      "country": "PT",
      "accountHolderName": "Deligo Urban Lda",
      "iban": "PT50123456789012345678901",
      "signerType": "AUTHORIZED_REPRESENTATIVE",
      "representativeName": "Maria Costa",
      "representativeIdNumber": "12345678",
      "signatureUrl": "operator-documents/o9b8.../SIGNATURE/7a2e....png",
      "termsAcceptedAt": "2026-12-10T09:00:00.000Z",
      "privacyAcceptedAt": "2026-12-10T09:00:00.000Z",
      "status": "SUBMITTED",
      "rejectionReason": null,
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "reviewedAt": null,
      "documents": [
        {
          "id": "d1...",
          "operatorId": "o9b8...",
          "type": "IMT_LICENCE_CERTIFICATE",
          "fileUrl": "operator-documents/o9b8.../IMT_LICENCE_CERTIFICATE/6f1c....pdf",
          "version": 1,
          "isCurrent": true,
          "status": "SUBMITTED",
          "issuedAt": null,
          "expiresAt": null,
          "uploadedById": "u4...",
          "submittedAt": "2026-12-10T08:50:00.000Z",
          "reviewedById": null,
          "reviewedAt": null,
          "rejectionReason": null,
          "createdAt": "2026-12-10T08:50:00.000Z",
          "updatedAt": "2026-12-10T08:50:00.000Z"
        }
      ]
    },
    "completedSteps": {
      "business": true,
      "location": true,
      "bank": true,
      "documents": true,
      "submitted": true
    }
  }
}
```

`photoUrl` is a public URL. `signatureUrl` and `documents[].fileUrl` are private storage keys, **not
links**, despite their names.

`completedSteps`:

| Step | True when |
|---|---|
| `business` | `tradingName`, `imtLicenceNumber` and `nif` are present |
| `location` | latitude, longitude, street, postalCode and country are present |
| `bank` | accountHolderName and iban are present |
| `documents` | `photoUrl` and all six required documents are on file |
| `submitted` | `submittedAt` is set and status is `SUBMITTED`, `UNDER_REVIEW` or `APPROVED` |

The IMT expiry date is recorded separately and is **not** part of `business`.

## 5. Business details

### `PATCH /api/v1/operator/onboarding/business`

Each save replaces this step. Optional fields you leave out are cleared.

```json
{
  "tradingName": "Deligo Urban",
  "legalCompanyName": "Deligo Urban Lda",
  "imtLicenceNumber": "IMT-12345",
  "nif": "123456789",
  "contactEmail": "ops@deligo.test",
  "contactPhone": "+351912345678"
}
```

| Field | Rule |
|---|---|
| `tradingName` | Required |
| `imtLicenceNumber` | Required, unique |
| `nif` | Required, unique; format is not checked |
| `legalCompanyName` | Optional |
| `contactEmail` | Optional email, or an empty string |
| `contactPhone` | Optional |

`409 CONFLICT` if the licence number or NIF belongs to another Operator.

`licenceIssuedAt` and `licenceExpiresAt` are deliberately **not** writable here. An Admin records
them during review; an `APPROVED` Operator requests renewals through
`PATCH /api/v1/operator/licence`.

## 6. Location

### `PATCH /api/v1/operator/onboarding/location`

```json
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "street": "Rua Augusta 1",
  "city": "Lisboa",
  "district": "Lisboa",
  "state": null,
  "postalCode": "1100-053",
  "country": "PT"
}
```

| Field | Rule |
|---|---|
| `latitude` | Required number, -90 to 90 |
| `longitude` | Required number, -180 to 180 |
| `street` | Required |
| `postalCode` | Required |
| `country` | Required |
| `city`, `district`, `state` | Optional |

This save replaces the step; omitted optional fields are cleared.

## 7. Bank details

### `PATCH /api/v1/operator/onboarding/bank`

```json
{
  "accountHolderName": "Deligo Urban Lda",
  "iban": "PT50 1234 5678 9012 3456 7890 1"
}
```

| Field | Rule |
|---|---|
| `accountHolderName` | Required |
| `iban` | Required; spaces removed and letters upper-cased; format checked |

## 8. Documents

Company documents and the signature go to **private** storage. Only the Operator photo is a public
file.

| File | Upload with | Send back |
|---|---|---|
| Operator photo | `POST /api/v1/upload`, `folder=fleet-documents` | the returned URL, as `photoUrl` |
| Company documents and signature | `POST /api/v1/operator/documents/uploads` | the returned `storageKey` |

### `POST /api/v1/operator/documents/uploads`

`multipart/form-data` with two fields and a `TVDE_OPERATOR` Bearer token:

| Field | Rule |
|---|---|
| `documentType` | `IMT_LICENCE_CERTIFICATE`, `REPRESENTATIVE_ID_FRONT`, `REPRESENTATIVE_ID_BACK`, `PROOF_OF_REGISTERED_ADDRESS`, `COMPANY_REGISTRATION_CERTIFICATE`, `IBAN_PROOF` or `SIGNATURE` |
| `file` | JPEG, PNG, WEBP or PDF, at most 10 MB. The content must match the type |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document file uploaded successfully",
  "data": {
    "storageKey": "operator-documents/<operatorId>/IBAN_PROOF/<uuid>.pdf",
    "mimeType": "application/pdf",
    "sizeBytes": 48213,
    "documentType": "IBAN_PROOF"
  }
}
```

The upload only stores the file. It is attached when you send the key in the next call. The route is
limited to 30 requests a minute.

### Opening your own document

`GET /api/v1/operator/documents/:documentId/download-url` returns `{ "url": "...", "expiresAt": "..." }`.
The link is short-lived: ask for it when the user clicks, and do not store it. A document saved before
private storage still holds a public URL in `fileUrl` and this route answers `409 LEGACY_FILE`.
There is no route for the Operator to download their own signature.

| Status | `code` | Cause |
|---|---|---|
| `400` | `PRIVATE_FILE_REQUIRED` | A URL, or a key that is not from your own upload |
| `400` | `PRIVATE_FILE_NOT_FOUND` | The key points to no stored file. Upload again |
| `400` | `INVALID_FILE_CONTENT` | The file content does not match its type |
| `422` | `VALIDATION_ERROR` | An old `...Url` document field, `signatureUrl` or `documentUrl` was sent |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Storage is down. Try again later |

### `PATCH /api/v1/operator/onboarding/documents`

Takes any subset, at least one field.

| Field | Expiry field (optional) |
|---|---|
| `photoUrl` (public URL) | none |
| `imtLicenceCertificateKey` | none; the Admin records the IMT expiry |
| `representativeIdFrontKey` | `representativeIdFrontExpiresAt` |
| `representativeIdBackKey` | `representativeIdBackExpiresAt` |
| `proofOfRegisteredAddressKey` | `proofOfRegisteredAddressExpiresAt` |
| `companyRegistrationCertificateKey` | `companyRegistrationCertificateExpiresAt` |
| `ibanProofKey` | `ibanProofExpiresAt` |

```json
{
  "photoUrl": "https://files.example.com/fleet-documents/operator.jpg",
  "imtLicenceCertificateKey": "operator-documents/<operatorId>/IMT_LICENCE_CERTIFICATE/<uuid>.pdf",
  "representativeIdFrontKey": "operator-documents/<operatorId>/REPRESENTATIVE_ID_FRONT/<uuid>.jpg",
  "representativeIdFrontExpiresAt": "2030-12-31T00:00:00Z",
  "representativeIdBackKey": "operator-documents/<operatorId>/REPRESENTATIVE_ID_BACK/<uuid>.jpg",
  "representativeIdBackExpiresAt": "2030-12-31T00:00:00Z",
  "proofOfRegisteredAddressKey": "operator-documents/<operatorId>/PROOF_OF_REGISTERED_ADDRESS/<uuid>.pdf",
  "companyRegistrationCertificateKey": "operator-documents/<operatorId>/COMPANY_REGISTRATION_CERTIFICATE/<uuid>.pdf",
  "ibanProofKey": "operator-documents/<operatorId>/IBAN_PROOF/<uuid>.pdf"
}
```

Rules:

- Expiry values are ISO UTC datetimes.
- A new file creates a new version. Send its expiry again, or it is empty.
- An expiry alone updates the existing document; `400` if there is none yet.
- `imtLicenceCertificateExpiresAt` is not accepted here. Sending it is `422`.
- `data` is the Operator with its current `documents[]`.

Required for submission: `photoUrl` and all six documents: `imtLicenceCertificateKey`,
`representativeIdFrontKey`, `representativeIdBackKey`, `proofOfRegisteredAddressKey`,
`companyRegistrationCertificateKey`, `ibanProofKey`.

## 9. Sign and submit

### `POST /api/v1/operator/onboarding/submit`

```json
{
  "signerType": "AUTHORIZED_REPRESENTATIVE",
  "representativeName": "Maria Costa",
  "representativeIdNumber": "12345678",
  "signatureKey": "operator-documents/<operatorId>/SIGNATURE/<uuid>.png",
  "termsAccepted": true,
  "privacyAccepted": true
}
```

| Field | Rule |
|---|---|
| `signerType` | `MYSELF` or `AUTHORIZED_REPRESENTATIVE` |
| `representativeName` | Required when `signerType` is `AUTHORIZED_REPRESENTATIVE` |
| `representativeIdNumber` | Optional |
| `signatureKey` | Required; `storageKey` from `POST /operator/documents/uploads` with `documentType=SIGNATURE` |
| `termsAccepted` | Must be exactly `true` |
| `privacyAccepted` | Must be exactly `true` |

Required beforehand: `tradingName`, `imtLicenceNumber`, `nif`, `latitude`, `longitude`, `street`,
`postalCode`, `country`, `accountHolderName`, `iban`, `photoUrl` and all six documents.

`licenceExpiresAt` is **not** required to submit. If a value is present, it must be in the future and
after `licenceIssuedAt`.

`200` returns the Operator with `status: "SUBMITTED"`. Missing items return `400 BAD_REQUEST` with
the field names in `message`.

## 10. Renew the IMT licence

### `PATCH /api/v1/operator/licence`

Requires a `TVDE_OPERATOR` token and an `APPROVED` Operator (`403` otherwise). This route stays
available after onboarding is locked.

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z",
  "documentKey": "operator-documents/<operatorId>/IMT_LICENCE_CERTIFICATE/<uuid>.pdf"
}
```

| Field | Rule |
|---|---|
| `licenceExpiresAt` | Required; future; after `licenceIssuedAt` |
| `licenceIssuedAt` | Optional; omitted keeps the stored value; cannot be in the future |
| `documentKey` | Optional evidence; `storageKey` from `POST /operator/documents/uploads` (`documentType=IMT_LICENCE_CERTIFICATE`). `documentUrl` is `422` |

Requires an existing `imtLicenceNumber`; otherwise `400`.

`202` returns a **renewal request** with `status: "PENDING"`, not the Operator row. The dates do not
change until an Admin approves it. Read the outcome from `data.licenceRenewal` on
`GET /api/v1/operator/onboarding/status`. Full shapes and UI states:
[IMT licence renewal](../05-operator-fleet-and-associations/tvde-operator-panel-licence-and-fleet-managers.md#1-imt-licence-renewal).

Before approval the Operator cannot set licence dates at all: the Admin records them during review.

## 11. The Admin decision

| Result | What the panel sees |
|---|---|
| Approved | Notification "KYC Approved"; `operator.status: "APPROVED"`, account `ACTIVE` |
| Rejected | Notification "KYC Rejected"; `operator.status: "REJECTED"`, `rejectionReason`; Operator stays signed in and may edit and resubmit |
| Blocked | All sessions end; sign-in is `403` |

Admin endpoints:

| Method | Path | Use |
|---|---|---|
| GET | `/api/v1/kyc/pending?role=TVDE_OPERATOR` | Operators with `SUBMITTED` or `UNDER_REVIEW` |
| PATCH | `/api/v1/kyc/:userId/accept-user` | Approve the Operator as a whole |
| PATCH | `/api/v1/kyc/:userId/reject-user` | Reject with `{ "rejectionReason": "..." }` |
| PATCH | `/api/v1/kyc/operators/:userId/licence-expiry` | Record the IMT licence expiry |
| GET | `/api/v1/kyc/operators/licence-renewals` | List licence renewal requests |
| PATCH | `/api/v1/kyc/operators/licence-renewals/:requestId/review` | Approve or reject a renewal |

Accepting an Operator sets its current documents to `VERIFIED` (except expired ones), clears
rejection/suspension reasons, and activates the account. Rejecting sets the current submitted
documents to `REJECTED` and leaves the account `PENDING_VERIFICATION`.

An Admin opens documents, renewal evidence and the signature through private download routes (see
the [Admin review guide](admin-and-super-admin-reviewing-registrations.md#7-reviewing-a-tvde-operator)).
There is no Admin endpoint for an Operator's address or bank details, and no list of approved
Operators. Keep the queue item while reviewing.

## 12. Fleet Managers

The Operator owner invites Fleet Managers with `POST /api/v1/operator/members/invitations`
(`{ "email", "permissions": [] }`, Operator `APPROVED`); the person accepts from the e-mail link with
`POST /api/v1/fleet-manager-invitations/accept`. The full lifecycle, and the `X-Operator-Id` header for
Fleet Managers of several Operators, are in the
[Fleet Manager guide](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md).

A Fleet Manager signs in with
`POST /api/v1/auth/fleet-manager/login` or `/auth/login` with `X-Auth-Portal: operator`, and needs an
`ACTIVE` membership under an Operator. They cannot use the onboarding routes.

Fleet Manager permissions include `DRIVER_VIEW`, `DRIVER_INVITE`, association permissions, vehicle
permissions and assignment permissions. The Operator owner implicitly has every permission. The
owner manages members through `GET /api/v1/operator/members` and
`PATCH /api/v1/operator/members/:memberId/permissions`.

## 13. Deprecated `/fleet/onboarding/*`

The old `GET /api/v1/fleet/onboarding/status` and
`PATCH /api/v1/fleet/onboarding/{business,location,bank,documents}` and
`POST /api/v1/fleet/onboarding/submit` still work and forward to the Operator implementation. They
use old field names and return the old `FleetManagerProfile` shape. Do not build new screens on them;
use `/operator/onboarding/*`.

## 14. Errors

| Status | `code` / message | Cause | What to do |
|---|---|---|---|
| `403` | `FORBIDDEN` `Onboarding profile cannot be modified in its current status` | Status is not `DRAFT` or `REJECTED` | Reload status; wait for review |
| `409` | `CONFLICT` | Licence number or NIF already used | Correct the value |
| `400` | `BAD_REQUEST` `Cannot submit onboarding. Missing required fields: ...` | Incomplete profile/documents | Show missing fields |
| `400` | `BAD_REQUEST` `The IMT licence expiry date must be in the future...` | Expired licence | Correct the date |
| `400` | `BAD_REQUEST` `Cannot set ...ExpiresAt: no ... document is on file yet...` | Expiry sent without file | Upload first |
| `422` | `VALIDATION_ERROR` | Bad field, unknown field, bad date, IMT expiry sent by Operator | Map fields |
| `400` | `PRIVATE_FILE_REQUIRED` / `PRIVATE_FILE_NOT_FOUND` | Wrong or missing storage key | Upload again |
| `404` | `NOT_FOUND` | No Operator profile | Restart sign-up/support |
| `401` | `UNAUTHORIZED` | Token expired/revoked | Refresh or sign in |
| `403` | `FORBIDDEN` | Account suspended/deactivated | Contact support |

## 15. After approval

The Operator can record/renew its licence, invite Drivers, manage associations, create vehicles,
assign Drivers to vehicles, and see Driver eligibility. Those workflows are covered in the operator,
vehicle and assignment folders of this guide.
