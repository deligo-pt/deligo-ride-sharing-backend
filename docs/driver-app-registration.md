# Driver App: Registration, from Sign-up to Approval

For the Driver app developer. All paths start with `/api/v1`. Headers, tokens, the response envelope and common errors are in [shared-auth-and-errors.md](shared-auth-and-errors.md).

## 0. The whole flow

1. Sign up with e-mail and password, verify the code.
2. `GET /driver-registrations/me` to build the screen.
3. Upload a profile photo, then save personal details and address.
4. Upload and submit the five documents.
5. Submit the registration.
6. Wait. The Admin verifies the documents, completes the registration and decides KYC.
7. Check eligibility before offering "Go online".

## 1. Four statuses that are not the same thing

| Status | Question | Values |
|---|---|---|
| Account `user.status` | May this account be used? | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `registration.status` | Is the application handed in? | `DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED` |
| `kycStatus` | Is the identity approved? | `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED` |
| Eligibility | May this Driver receive rides now? | `eligible` plus `reasons[]` |

Completing a registration does not approve KYC, approving KYC does not complete the registration, and neither makes the Driver eligible.

## 2. Sign up, sign in, recover

### Sign up

`POST /auth/driver/signup`

```json
{ "email": "ana@example.com", "password": "Str0ng!pass", "referralCode": "DLABC234" }
```

`referralCode` is optional. `200`: `data` is `{ authSessionId, channel: "EMAIL", maskedTarget, expiresIn: 300 }`.

`POST /auth/driver/verify-otp`

```json
{ "authSessionId": "<uuid>", "email": "ana@example.com", "otp": "482913" }
```

`201`: `data.user` and `data.tokens`. The Driver is now signed in with `status: "PENDING_VERIFICATION"`, which is enough for everything in this guide.

`POST /auth/driver/resend-otp` with `{ "authSessionId": "<uuid>" }` sends a new code.

Local testing: when the server runs with `NODE_ENV=development`, a sign-up e-mail ending in `@deligo.test` always uses the code **`123456`** and no real e-mail is sent. Other addresses get a random code.

(`POST /auth/verify-otp` also works for this code. It adds `data.isNewUser`.)

`data.user`: `id`, `email`, `phone`, `firstName`, `lastName`, `role`, `status`, `profilePicture`, `preferredLanguage`, `referralCode`, `isEmailVerified`, `isPhoneVerified`, `createdAt`.

### Sign in

`POST /auth/login` with header `X-Auth-Portal: driver`

```json
{ "email": "ana@example.com", "password": "Str0ng!pass", "rememberMe": true }
```

`200`: `data.user`, `data.tokens`. Native apps also send `X-Client-Platform: mobile` to receive `data.tokens.refreshToken`.

### Forgot password

Both with `X-Auth-Portal: driver`.

1. `POST /auth/forgot-password` `{ "email": "..." }`. `200`: `data.result` has `resetSessionId`, `maskedTarget`, `expiresIn`, `maxAttempts`. The answer is the same whether or not the account exists.
2. `POST /auth/reset-password` `{ "resetSessionId", "otp", "password" }`. Signs out every session.

### Errors

| Status | When | What to do |
|---|---|---|
| 409 `CONFLICT` | Sign-up with a registered e-mail | Offer sign-in |
| 400 `BAD_REQUEST` | Wrong code (`meta.attemptsRemaining`), expired code, invalid referral code, bad reset session | Show `message` |
| 404 `NOT_FOUND` | The sign-up session expired | Restart sign-up |
| 401 `UNAUTHORIZED` | "Invalid credentials" | |
| 403 `FORBIDDEN` | Not a Driver account, suspended or deactivated | Show `message` |
| 429 | Cooldown, quota, too many tries | Wait |
| 502 `OTP_EMAIL_DELIVERY_FAILED` | Code not sent | Retry later |

## 3. Personal details and address

All need a Driver access token.

### `GET /driver-registrations/me`

```json
{
  "registration": null,
  "editable": true,
  "identityLocked": false,
  "kycStatus": "NOT_SUBMITTED",
  "personalInfo": {
    "firstName": null, "lastName": null, "email": "ana@example.com", "phone": null,
    "profilePicture": null, "dateOfBirth": null, "nationality": null, "nif": null,
    "imtDriverRegistrationNumber": null,
    "licenseNumber": null, "licenseCategory": null, "licenseIssueDate": null
  },
  "address": null,
  "checklist": {
    "personalInfoComplete": false,
    "addressComplete": false,
    "documentsComplete": false,
    "missingItems": [{ "path": "personalInfo.nif", "message": "nif is required" }]
  },
  "documents": [{ "type": "DRIVING_LICENCE", "state": "MISSING" }]
}
```

(The object above is `data`. `documents` always has five entries.)

- `registration` is `null` until the first save. Afterwards it has `id`, `method` (`SELF`), `status`, `submittedAt`, `completedAt`, `createdAt`, `updatedAt`.
- `editable`: whether the registration can be edited now.
- `identityLocked`: see [After KYC approval](#after-kyc-approval).

| `documents[].state` | Meaning | Can submit registration | Driver action |
|---|---|---|---|
| `VERIFIED` | Approved and in date | Yes | None |
| `PENDING` | Awaiting review | Yes | Wait |
| `MISSING` | Not on file | No | Upload |
| `REJECTED` | Refused | No | Upload again |
| `EXPIRED` | Past its date | No | Upload a new one |
| `EXPIRY_MISSING` | No expiry date | No | Upload again with the date |
| `RECONCILIATION_REQUIRED` | An older document an Admin must check | Sometimes | Follow `missingItems` |

### Profile photo

`POST /upload`, `multipart/form-data` with `folder=avatars` and `file` (JPEG, PNG or WEBP, at most 10 MB). Send the returned `url` as `profilePicture`.

### `PUT /driver-registrations/me`

Creates the draft or updates it. Every field is optional and omitted fields are not changed, except that `address`, when sent, **replaces the whole address**.

```json
{
  "firstName": "Ana",
  "lastName": "Silva",
  "profilePicture": "<url from POST /upload>",
  "dateOfBirth": "1990-05-20",
  "nationality": "PT",
  "nif": "123456789",
  "imtDriverRegistrationNumber": "IMT-12345",
  "licenseNumber": "L-1234567",
  "licenseCategory": "B",
  "licenseIssueDate": "2015-03-04",
  "address": {
    "streetName": "Rua Augusta",
    "buildingNumber": "12A",
    "addressLine2": null,
    "postalCode": "1100-053",
    "city": "Lisboa",
    "municipality": "Lisboa",
    "district": "Lisboa",
    "countryCode": "PT"
  }
}
```

`200` returns the `GET /me` shape. **Do not send `null` or `""` for a personal field with no value: leave the key out.** Unknown keys are `422`.

| Field | Rule | Required to submit |
|---|---|---|
| `firstName`, `lastName` | 1 to 100 characters | Yes |
| `profilePicture` | URL from `POST /upload` with `folder=avatars` | Yes |
| `dateOfBirth` | `YYYY-MM-DD`, from 1900, at least 18 today in Lisbon | Yes |
| `nationality` | Two-letter country code | Yes |
| `nif` | 9 digits, not starting with `0`, valid check digit, unique | Yes |
| `imtDriverRegistrationNumber` | 1 to 50 characters | Yes |
| `licenseNumber` | 4 to 32 letters, digits, spaces, dots, slashes or hyphens; unique | Yes |
| `licenseCategory` | `AM`, `A1`, `A2`, `A`, `B1`, `B`, `BE`, `C1`, `C1E`, `C`, `CE`, `D1`, `D1E`, `D` or `DE` | Yes |
| `licenseIssueDate` | `YYYY-MM-DD`, not in the future | Yes |
| `address.streetName` | 1 to 255 | Yes |
| `address.buildingNumber` | 1 to 32 | Yes |
| `address.addressLine2` | Up to 255, may be `null` | No |
| `address.postalCode` | `XXXX-XXX` | Yes |
| `address.city` | 1 to 120 | Yes |
| `address.municipality`, `address.district` | Up to 120, may be `null` | No |
| `address.countryCode` | `PT` only | Yes |

## 4. Submit and cancel

### `POST /driver-registrations/me/submit`

No body. `200`: the `GET /me` shape plus `outcome` (`APPLIED`, or `UNCHANGED` if already submitted). Submitting approves nothing. If `kycStatus` was `NOT_SUBMITTED` or `PENDING_DOCS` it becomes `UNDER_REVIEW`.

If something is missing: `422 REGISTRATION_INCOMPLETE`, with one `errorSources` entry per gap (`personalInfo.nif`, `address`, `documents.TAX_ID`). Map each path to the screen that fixes it.

### `POST /driver-registrations/me/cancel`

No body. Works from `DRAFT` and `SUBMITTED`; `outcome` as above. A `COMPLETED` registration cannot be cancelled (`409`). A later `PUT` reopens it as `DRAFT`.

### When can the Driver edit?

| Registration | `PUT /me` |
|---|---|
| None, `DRAFT`, `CANCELLED` | Allowed |
| `SUBMITTED` | `409`. Cancel first |
| `COMPLETED` | `409`, except a new address for an approved Driver |
| `SUBMITTED` or `COMPLETED` after KYC or a required document was rejected | Allowed. It returns to `DRAFT`: submit again |
| `method: "OPERATOR_INVITED"` | Same rules as above, after accepting the invitation |

A registration submitted before the licence fields existed can still receive them while they are empty.

### Invited Drivers

An Operator or Fleet Manager can invite a Driver by e-mail. The link opens `<INVITATION_BASE_URL>/driver-invitations/accept?token=...`. The page calls, without signing in:

`POST /driver-invitations/accept` `{ "token", "password", "firstName"?, "lastName"?, "phone"? }`

Then sign in with `POST /auth/driver/login` and continue from section 3. For an address that already has a Driver account, `password` is that account's password. Accepting does not create the Operator association: the Operator still invites the Driver to one.

| Status | `code` | Meaning |
|---|---|---|
| 404 | `INVITATION_NOT_FOUND` | Unknown or replaced link |
| 409 | `INVITATION_NOT_PENDING` | Already used or revoked |
| 410 | `INVITATION_EXPIRED` | Older than 7 days: ask for a new one |
| 409 | `INVITATION_EMAIL_IN_USE` | The address belongs to another kind of account |

## 5. Documents

Identity documents go to **private** storage through these endpoints. Do not use `POST /upload` for them.

| `documentType` | Files (`role`) | `expiresAt` |
|---|---|---|
| `DRIVING_LICENCE` | `FRONT` and `BACK` | **Required** |
| `IDENTITY_DOCUMENT` | `FRONT` and `BACK` | Optional |
| `DRIVER_SELFIE` | `SINGLE` (image only, no PDF) | Optional |
| `PROOF_OF_ADDRESS` | `SINGLE` | Optional |
| `TAX_ID` | `SINGLE` | Optional |

> `GET /kyc/requirements` (public, for labels and help text) names two types differently: `DRIVING_LICENSE` and `NATIONAL_ID`. Use the names in the table above on `/driver-documents`.

### Step 1: `POST /driver-documents/uploads`

`multipart/form-data` with exactly `documentType`, `role` and `file`. One file per call. JPEG, PNG, WEBP or PDF, at most 10 MB; the content must match the declared type.

`201`: `data` is `{ storageKey, documentType, role, mimeType, sizeBytes, contentSha256 }`. No URL is returned.

### Step 2: `POST /driver-documents`

```json
{
  "documentType": "DRIVING_LICENCE",
  "expiresAt": "2031-12-31T00:00:00Z",
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00Z",
  "files": [
    { "role": "FRONT", "storageKey": "<from step 1>" },
    { "role": "BACK", "storageKey": "<from step 1>" }
  ]
}
```

`documentNumber` and `issuedAt` are optional. `201`: `data.record` (`id`, `type`, `version`, `status: "SUBMITTED"`, `files[]`, ...) and `data.legacyProjection` (internal; ignore it).

- Submit within 23 hours of uploading (the default), otherwise `400 UPLOAD_EXPIRED`.
- Submitting a type again creates a new version. A verified version stays in force until the new one is approved.
- While onboarding, `kycStatus` becomes `PENDING_DOCS`, then `UNDER_REVIEW` once all five are on file and none is rejected. Submitting here does not change an approved Driver's KYC.

### Reading documents

| Method and path | Returns |
|---|---|
| `GET /driver-documents/me` | `data.documents[]`: `type`, `currentRecord` (in force), `latestRecord` (a newer one), either may be `null` |
| `GET /driver-documents/me/history?type=&page=&limit=` | `data.items[]` and `meta`. `limit` default 50, max 100 |

A record: `id`, `type`, `version`, `status`, `isCurrent`, `isExpired`, `acceptedInReview`, `documentNumber`, `issuedAt`, `expiresAt`, `submittedAt`, `createdAt`, `reviewedAt`, `rejectionReason`, `files[]`.

Record `status`: `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`.

A file: `id`, `role`, `mimeType`, `sizeBytes`, `storage` (`PRIVATE` or `LEGACY`), `legacyUrl`, `downloadPath`.

### Previewing a file

- `storage: "PRIVATE"`: call `downloadPath`, which is `GET /driver-documents/files/:fileId/download-url`. `data` is `{ url, expiresAt }`.
- `storage: "LEGACY"`: open `legacyUrl`.

About the signed `url`:

- It lasts 120 seconds by default. Ask for it when the user taps the file, not in advance.
- Use it exactly as returned: do not change the host or the query string, and do not add your `Authorization` header.
- Images open inline; PDFs download.
- Anyone holding it can open the file until it expires. Do not store, log or share it.

### `private-document:<fileId>` markers

Older endpoints (`GET /kyc/status`, `GET /kyc/documents/me`, `GET /drivers/me`) return `private-document:<fileId>` in a `...Url` field when the file is private. **It is not a link.** Strip the prefix and request a download URL for that `fileId`. For the licence and identity document it names the front.

### The older `POST /kyc/documents`

Retired: it answers `410 ENDPOINT_RETIRED`. Use the two steps above. Documents already submitted through it can still be read and reviewed.

## 6. After submitting: review, rejection, resubmission

| Event | What the app sees | Next step |
|---|---|---|
| One document approved | Notification "Document approved" | Wait |
| One document rejected | Notification "Document rejected"; record has `rejectionReason`; `kycStatus` may become `REJECTED` | Upload and submit that document again, then submit the registration again if it reopened |
| Registration completed | `registration.status: "COMPLETED"` (no notification) | Wait for KYC |
| KYC approved | Notification "KYC approved"; `kycStatus: "APPROVED"`, account `ACTIVE` | Check eligibility |
| KYC rejected | Notification "KYC rejected"; **all sessions end (`401`)** | Sign in again, fix, resubmit documents and the registration |
| Account blocked or suspended | All sessions end; sign-in is `403` | Contact support |

There is no separate "reject registration" action: a rejected document or a KYC rejection makes `editable` `true` again. A rejected renewal of a document that is still validly approved reopens nothing.

### After KYC approval

When `identityLocked` is `true`:

- `firstName`, `lastName`, `profilePicture`, `dateOfBirth`, `nationality`, `nif`, `imtDriverRegistrationNumber`, `licenseNumber`, `licenseCategory` and `licenseIssueDate` that already have a value cannot be changed: `409 IDENTITY_LOCKED_AFTER_KYC_APPROVAL`, one `errorSources` entry per field, nothing saved.
- An empty one can be filled in once. Sending the stored value again is accepted.
- The address can still be changed while `DRAFT`, `CANCELLED` or `COMPLETED`, not while `SUBMITTED`.

Ask the Driver to check these values before the first save: no endpoint corrects them after approval. `PATCH /profile/me` still accepts names for an approved Driver; do not offer name editing there when `identityLocked` is `true`.

## 7. Going online

`GET /drivers/me/eligibility`: `data` includes `eligible`, `qualified`, `isAvailable` and `reasons[]` (`code`, `message`). Use `eligible` for the button; never derive it from the other statuses. The call also switches a no-longer-qualified Driver offline.

Go online with `PATCH /profile/me` `{ "isAvailable": true }`. If refused: `403 DRIVER_NOT_ELIGIBLE`, with reason codes in `errorSources[].path`.

Going online also needs a phone number. Sign-up is by e-mail, so add one once, with the Driver's token:

1. `POST /profile/me/contact/request-otp` `{ "type": "PHONE", "phone": "+351912345678" }` returns `authSessionId`.
2. `POST /profile/me/contact/verify-otp` `{ "authSessionId", "otp" }`.

Drivers can add only a phone here (`type: "EMAIL"` is `403`), and a verified number cannot be replaced. A number already verified on another account, including a customer account, is refused (`409`).

An approved Driver also needs an active Operator association and an approved, assigned vehicle. The Operator creates both; the Driver accepts the association with `PATCH /drivers/me/associations/:id/accept`.

| Area | Reason codes |
|---|---|
| Account | `USER_NOT_ACTIVE`, `USER_SUSPENDED`, `DRIVER_PROFILE_MISSING`, `DRIVER_PROFILE_DELETED`, `DRIVER_SUSPENDED`, `DRIVER_BLOCKED`, `KYC_NOT_APPROVED` |
| Documents | `DRIVER_DOCUMENTS_MISSING`, `DRIVER_DOCUMENTS_PENDING`, `DRIVER_DOCUMENTS_REJECTED`, `DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING` |
| Operator | `OPERATOR_ASSOCIATION_MISSING`, `_PENDING`, `_SUSPENDED`, `_TERMINATED`, `OPERATOR_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `OPERATOR_LICENCE_EXPIRED`, `OPERATOR_LICENCE_EXPIRY_MISSING` |
| Vehicle | `VEHICLE_ASSIGNMENT_MISSING`, `VEHICLE_ASSIGNMENT_NOT_ACTIVE`, `ASSIGNMENT_CONFLICT`, `VEHICLE_NOT_APPROVED`, `VEHICLE_SUSPENDED`, `VEHICLE_OPERATOR_MISMATCH`, `VEHICLE_DOCUMENT_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`, `VEHICLE_DOCUMENT_EXPIRY_MISSING` |
| Ride | `DRIVER_HAS_ACTIVE_RIDE` (already on a ride) |

## 8. Registration and document errors

| Status | `code` | Where | Meaning and what to do |
|---|---|---|---|
| 404 | `REGISTRATION_NOT_FOUND` | submit, cancel | Save first with `PUT /me` |
| 422 | `REGISTRATION_INCOMPLETE` | submit | See `errorSources` |
| 409 | `NIF_ALREADY_IN_USE` | `PUT /me` | Nothing was saved |
| 409 | `LICENCE_NUMBER_ALREADY_IN_USE` | `PUT /me` | Nothing was saved |
| 409 | `IDENTITY_LOCKED_AFTER_KYC_APPROVAL` | `PUT /me` | Nothing was saved |
| 409 | `CONFLICT` | registration, documents | State does not allow it (submitted, completed, account suspended, file already submitted) |
| 400 | `NO_FILE`, `INVALID_FILE_TYPE`, `INVALID_FILE_CONTENT` | upload | Missing, disallowed or mislabelled file |
| 400 | `UNKNOWN_FILE` | submit document | Not your upload for this type and side |
| 400 | `UPLOAD_EXPIRED` | submit document | Upload again |
| 409 | `LEGACY_FILE` | download link | Open `legacyUrl` |
| 413 | `FILE_TOO_LARGE` | upload | Over 10 MB |
| 503 | `PRIVATE_STORAGE_UNAVAILABLE` | documents | Try later |
