# Driver App: Registration from Sign-up to Approval

For the Driver app developer. All paths start with `/api/v1`. Shared headers, cookies and errors are
in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

This is the complete self-registration journey: sign-up, personal details, Portuguese address, five
private documents, submission, Admin review, rejection/resubmission and KYC approval.

A Driver invited by an Operator first accepts on the
[invitation accept page](../05-operator-fleet-and-associations/driver-invitations.md#2-accept-page), then
signs in and continues from step 2 below.

## 1. The whole flow

```text
1. Sign up with email + password, verify the email code.
2. GET /driver-registrations/me to build the screen.
3. Upload an avatar, save personal details and address.
4. Upload and submit the five private documents.
5. Submit the registration.
6. Wait. An Admin verifies the documents, completes the registration and decides KYC.
7. Check eligibility before showing "Go online".
```

## 2. Four statuses that are not the same

| Status | Question | Values |
|---|---|---|
| `user.status` | May the account be used? | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `registration.status` | Is the application handed in? | `DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED` |
| `kycStatus` | Is the identity approved? | `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED` |
| Eligibility | May the Driver receive rides now? | `eligible` plus `reasons[]` |

Completing a registration does not approve KYC. Approving KYC does not complete the registration.
Neither makes the Driver eligible. An active Operator association and an approved assigned vehicle
are also required.

## 3. Sign up and sign in

The full details are in
[driver-authentication.md](../01-authentication-and-sessions/driver-authentication.md).

```http
POST /api/v1/auth/driver/signup
POST /api/v1/auth/driver/verify-otp
POST /api/v1/auth/driver/resend-otp
POST /api/v1/auth/driver/login
```

`verify-otp` returns `201` with `data.user` and `data.tokens`. The new Driver is
`status: "PENDING_VERIFICATION"` and can use every endpoint in this guide. The Driver profile starts
with `kycStatus: "NOT_SUBMITTED"`.

## 4. Read the registration screen

### `GET /api/v1/driver-registrations/me`

Requires a Driver Bearer token.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Registration retrieved",
  "data": {
    "registration": null,
    "editable": true,
    "identityLocked": false,
    "kycStatus": "NOT_SUBMITTED",
    "personalInfo": {
      "firstName": null,
      "lastName": null,
      "email": "ana@example.com",
      "phone": null,
      "profilePicture": null,
      "dateOfBirth": null,
      "nationality": null,
      "nif": null,
      "imtDriverRegistrationNumber": null,
      "licenseNumber": null,
      "licenseCategory": null,
      "licenseIssueDate": null
    },
    "address": null,
    "checklist": {
      "personalInfoComplete": false,
      "addressComplete": false,
      "documentsComplete": false,
      "missingItems": [
        { "path": "personalInfo.nif", "message": "nif is required" }
      ]
    },
    "documents": [
      { "type": "DRIVING_LICENCE", "state": "MISSING" },
      { "type": "IDENTITY_DOCUMENT", "state": "MISSING" },
      { "type": "DRIVER_SELFIE", "state": "MISSING" },
      { "type": "PROOF_OF_ADDRESS", "state": "MISSING" },
      { "type": "TAX_ID", "state": "MISSING" }
    ]
  }
}
```

- `registration` is `null` until the first save. Afterwards it has `id`, `method` (`SELF`), `status`,
  `submittedAt`, `completedAt`, `createdAt`, `updatedAt`.
- `editable` tells the screen whether to allow edits.
- `identityLocked` becomes `true` after KYC approval.
- `documents` always has five entries, in this order.

### Document states

| `documents[].state` | Meaning | Can submit registration? | Driver action |
|---|---|---|---|
| `VERIFIED` | Approved and in date | Yes | None |
| `PENDING` | Awaiting review | Yes | Wait |
| `MISSING` | Not on file | No | Upload |
| `REJECTED` | Refused | No | Upload again |
| `EXPIRED` | Past its date | No | Upload a new one |
| `EXPIRY_MISSING` | No expiry date | No | Upload again with the date |
| `RECONCILIATION_REQUIRED` | Older document an Admin must check | Sometimes | Follow `missingItems` |

## 5. Profile photo

1. `POST /api/v1/upload` as `multipart/form-data` with `file` and `folder=avatars`. Requires the
   Driver Bearer token.
2. `201` returns `data.url`.
3. Send that URL as `profilePicture` in `PUT /driver-registrations/me`.

JPEG, PNG or WEBP, maximum 10 MB. Do not use the private document route for the avatar.

## 6. Save personal details and address

### `PUT /api/v1/driver-registrations/me`

Creates the draft or updates it. Every field is optional; omitted fields are unchanged. Sending
`address` **replaces the whole address**.

```json
{
  "firstName": "Ana",
  "lastName": "Silva",
  "profilePicture": "https://files.example.com/avatars/ana.jpg",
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

`200` returns the `GET /me` shape.

**Do not send `null` or `""` for a personal field with no value: leave the key out.** Unknown keys are
`422`. `addressLine2`, `municipality` and `district` may be `null`.

| Field | Rule | Required to submit |
|---|---|---|
| `firstName`, `lastName` | 1–100 characters | Yes |
| `profilePicture` | URL from `POST /upload` with `folder=avatars` | Yes |
| `dateOfBirth` | `YYYY-MM-DD`, from 1900, at least 18 today in Lisbon | Yes |
| `nationality` | Two-letter ISO country code | Yes |
| `nif` | 9 digits, not starting with 0, valid check digit, unique | Yes |
| `imtDriverRegistrationNumber` | 1–50 characters | Yes |
| `licenseNumber` | 4–32 letters, digits, spaces, dots, slashes or hyphens (upper-cased); unique | Yes |
| `licenseCategory` | `AM`, `A1`, `A2`, `A`, `B1`, `B`, `BE`, `C1`, `C1E`, `C`, `CE`, `D1`, `D1E`, `D` or `DE` | Yes |
| `licenseIssueDate` | `YYYY-MM-DD`, not in the future | Yes |
| `address.streetName` | 1–255 | Yes |
| `address.buildingNumber` | 1–32 | Yes |
| `address.addressLine2` | Up to 255, may be `null` | No |
| `address.postalCode` | `XXXX-XXX` | Yes |
| `address.city` | 1–120 | Yes |
| `address.municipality`, `address.district` | Up to 120, may be `null` | No |
| `address.countryCode` | `PT` only | Yes |

The NIF and the licence number are unique. A duplicate is `409 NIF_ALREADY_IN_USE` or
`409 LICENCE_NUMBER_ALREADY_IN_USE`; nothing is saved. The licence expiry date is not entered here: it
comes from the `DRIVING_LICENCE` document.

## 7. Submit or cancel

### `POST /api/v1/driver-registrations/me/submit`

No body. `200` returns the `GET /me` shape plus `outcome` (`APPLIED`, or `UNCHANGED` if already
submitted).

- Submitting approves nothing.
- If `kycStatus` was `NOT_SUBMITTED` or `PENDING_DOCS`, it becomes `UNDER_REVIEW`.
- If something is missing, `422 REGISTRATION_INCOMPLETE` with one `errorSources` entry per gap, for
  example `personalInfo.nif`, `address`, `documents.TAX_ID`.

### `POST /api/v1/driver-registrations/me/cancel`

No body. Works from `DRAFT` and `SUBMITTED`. `200` returns `outcome` plus the registration shape.
A `COMPLETED` registration cannot be cancelled (`409`). A later `PUT` reopens a cancelled
registration as `DRAFT`.

### When can the Driver edit?

| Registration state | `PUT /me` |
|---|---|
| None, `DRAFT`, `CANCELLED` | Allowed |
| `SUBMITTED` | `409`. Cancel first. |
| `COMPLETED` | `409`, except a new address for an approved Driver |
| `SUBMITTED` or `COMPLETED` after KYC or a required document was rejected | Allowed; returns to `DRAFT` |
| `method: "OPERATOR_INVITED"` | `409`; not handled by these endpoints |

## 8. Private documents

Identity documents go to **private** storage through these endpoints. Do **not** use
`POST /api/v1/upload` for them.

| `documentType` | Files (`role`) | `expiresAt` |
|---|---|---|
| `DRIVING_LICENCE` | `FRONT` and `BACK` | Required |
| `IDENTITY_DOCUMENT` | `FRONT` and `BACK` | Optional |
| `DRIVER_SELFIE` | `SINGLE` (image only, no PDF) | Optional |
| `PROOF_OF_ADDRESS` | `SINGLE` | Optional |
| `TAX_ID` | `SINGLE` | Optional |

`GET /api/v1/kyc/requirements` is public and useful for labels/help text. It names two types
differently: `DRIVING_LICENSE` and `NATIONAL_ID`. Use the names in the table above on
`/driver-documents`.

### 8.1 Upload one file

`POST /api/v1/driver-documents/uploads`

`multipart/form-data` with exactly:

| Field | Value |
|---|---|
| `documentType` | One of the five types |
| `role` | `FRONT`, `BACK` or `SINGLE`, matching the type |
| `file` | JPEG, PNG, WEBP or PDF, maximum 10 MB; content must match the declared type |

One file per call.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document file uploaded successfully",
  "data": {
    "storageKey": "driver-documents/3f3a.../DRIVING_LICENCE/1a2b....jpg",
    "documentType": "DRIVING_LICENCE",
    "role": "FRONT",
    "mimeType": "image/jpeg",
    "sizeBytes": 48213,
    "contentSha256": "8f14e45fceea167a5a36dedd4bea2543..."
  }
}
```

No URL is returned. Keep `storageKey` for the submit call.

### 8.2 Submit the document version

`POST /api/v1/driver-documents`

```json
{
  "documentType": "DRIVING_LICENCE",
  "expiresAt": "2031-12-31T00:00:00Z",
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00Z",
  "files": [
    { "role": "FRONT", "storageKey": "<from upload>" },
    { "role": "BACK", "storageKey": "<from upload>" }
  ]
}
```

`documentNumber` and `issuedAt` are optional. `expiresAt` is required for `DRIVING_LICENCE`.
`issuedAt` cannot be in the future; `expiresAt` must be after `issuedAt`.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Document submitted for review",
  "data": {
    "record": {
      "id": "d4f1...",
      "driverProfileId": "3f3a...",
      "type": "DRIVING_LICENCE",
      "version": 1,
      "status": "SUBMITTED",
      "isCurrent": false,
      "expiresAt": "2031-12-31T00:00:00.000Z",
      "documentNumber": "L-1234567",
      "issuedAt": "2021-01-15T00:00:00.000Z",
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "reviewedAt": null,
      "rejectionReason": null,
      "files": [
        { "id": "f1...", "role": "FRONT", "mimeType": "image/jpeg", "sizeBytes": 48213 },
        { "id": "f2...", "role": "BACK", "mimeType": "image/jpeg", "sizeBytes": 47112 }
      ]
    },
    "legacyProjection": {
      "outcome": "PROJECTED",
      "problems": []
    }
  }
}
```

`legacyProjection` is internal; do not render it. Submit within 23 hours of uploading, otherwise
`400 UPLOAD_EXPIRED`. Submitting the same type again creates a new version. A verified version stays
in force until the new one is approved. While onboarding, `kycStatus` becomes `PENDING_DOCS`, then
`UNDER_REVIEW` once all five are on file and none is rejected. Submitting here does not change an
approved Driver's KYC.

### 8.3 Read documents

| Method | Path | Returns |
|---|---|---|
| GET | `/api/v1/driver-documents/me` | `data.documents[]`: `type`, `currentRecord`, `latestRecord`; either record may be `null` |
| GET | `/api/v1/driver-documents/me/history?type=&page=&limit=` | `data.items[]` and `meta`; default limit 50, max 100 |

A record:

```json
{
  "id": "d4f1...",
  "type": "DRIVING_LICENCE",
  "version": 1,
  "status": "VERIFIED",
  "isCurrent": true,
  "isExpired": false,
  "acceptedInReview": false,
  "documentNumber": "L-1234567",
  "issuedAt": "2021-01-15T00:00:00.000Z",
  "expiresAt": "2031-12-31T00:00:00.000Z",
  "submittedAt": "2026-12-10T09:00:00.000Z",
  "createdAt": "2026-12-10T09:00:00.000Z",
  "reviewedAt": "2026-12-10T10:00:00.000Z",
  "rejectionReason": null,
  "files": [
    {
      "id": "f1...",
      "role": "FRONT",
      "mimeType": "image/jpeg",
      "sizeBytes": 48213,
      "storage": "PRIVATE",
      "legacyUrl": null,
      "downloadPath": "/api/v1/driver-documents/files/f1.../download-url"
    }
  ]
}
```

Record `status`: `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`,
`EXPIRED`, `SUPERSEDED`.

A file has `id`, `role`, `mimeType`, `sizeBytes`, `storage` (`PRIVATE` or `LEGACY`), `legacyUrl`,
`downloadPath`.

### 8.4 Preview a private file

- `storage: "PRIVATE"`: call `downloadPath`, which is
  `GET /api/v1/driver-documents/files/:fileId/download-url`. `data` is `{ url, expiresAt }`.
- `storage: "LEGACY"`: open `legacyUrl`.
- The signed URL lasts 120 seconds. Request it when the user taps the file.
- Use it exactly as returned. Do not add your `Authorization` header.
- Images open inline; PDFs download.
- Do not store, log or share the URL.

### 8.5 Older `private-document:<fileId>` markers

Older endpoints (`GET /kyc/status`, `GET /kyc/documents/me`, `GET /drivers/me`) may return
`private-document:<fileId>` in a `...Url` field. It is **not a link**. Strip the prefix and request a
download URL for that id.

## 9. What happens after submission

| Event | What the app sees | Next step |
|---|---|---|
| One document approved | Notification "Document approved" | Wait |
| One document rejected | Notification "Document rejected"; record has `rejectionReason`; `kycStatus` may become `REJECTED` | Upload and submit that document again; resubmit the registration if it reopened |
| Registration completed | `registration.status: "COMPLETED"` (no notification) | Wait for KYC |
| KYC approved | Notification "KYC approved"; `kycStatus: "APPROVED"`, account `ACTIVE` | Check eligibility |
| KYC rejected | Notification "KYC rejected"; **all sessions end (`401`)** | Sign in again, fix, resubmit documents and registration |
| Account blocked or suspended | All sessions end; sign-in is `403` | Contact support |

There is no separate "reject registration" endpoint. A rejected document or KYC rejection makes
`editable` true again. A rejected renewal of a document that is still validly approved reopens
nothing.

## 10. Name lock and identity lock

### Legal name: locked from submission

Once the registration is submitted, `firstName` and `lastName` cannot be changed through
`PATCH /profile/me`: a changed value is `409 DRIVER_PROFILE_FIELD_LOCKED`, with one `errorSources`
entry per field (`path: "firstName"` or `"lastName"`) and nothing saved. Sending the stored value
again is accepted. Make the name fields read-only in the profile screen from submission on, including
after approval.

The lock is lifted when the registration is cancelled, or goes back to `DRAFT` because an editable
registration was saved again. A wrong name on an approved Driver is corrected by support.

### After KYC approval: identity lock

When `identityLocked` is `true`:

- `firstName`, `lastName`, `profilePicture`, `dateOfBirth`, `nationality`, `nif`,
  `imtDriverRegistrationNumber`, `licenseNumber`, `licenseCategory` and `licenseIssueDate` that already
  have a value cannot be changed:
  `409 IDENTITY_LOCKED_AFTER_KYC_APPROVAL`, one `errorSources` entry per field, nothing saved.
- An empty one can be filled in once. Sending the stored value again is accepted.
- The address can still be changed while `DRAFT`, `CANCELLED` or `COMPLETED`, not while `SUBMITTED`.

Ask the Driver to check these values before the first save. No endpoint corrects them after approval.

## 11. Going online

KYC approval is not enough to take rides. The Driver also needs:

- verified `GROUP_2` and `CMTVDE` certificates, uploaded through `/driver-documents`;
- an Admin-recorded criminal-record check;
- an Admin-verified IMT registration expiry. Changing `imtDriverRegistrationNumber` clears that
  verification, so the Admin has to record it again.

`GET /api/v1/drivers/me/eligibility` returns `eligible`, `qualified`, `isAvailable`, `status`,
`reasonCodes`, `canonicalReasons`, `reasons`, `warnings`, `appliedOverrides` and `calculatedAt`.
Use `eligible` for the button; never derive it from the other statuses.

Go online with `PATCH /api/v1/profile/me`:

```json
{ "isAvailable": true }
```

If refused: `403 DRIVER_NOT_ELIGIBLE`, with reason codes in `errorSources[].path`.

An approved Driver also needs an active Operator association and an approved, assigned vehicle. A
newly registered Driver with no association stays at `OPERATOR_ASSOCIATION_MISSING`.

## 12. Errors

| Status | `code` | Where | Meaning and what to do |
|---|---|---|---|
| `404` | `REGISTRATION_NOT_FOUND` | submit, cancel | Save first with `PUT /me` |
| `422` | `REGISTRATION_INCOMPLETE` | submit | See `errorSources`; map each path to a screen |
| `409` | `NIF_ALREADY_IN_USE` | `PUT /me` | Nothing was saved; use the correct NIF |
| `409` | `LICENCE_NUMBER_ALREADY_IN_USE` | `PUT /me` | Nothing was saved; check the licence number |
| `410` | `ENDPOINT_RETIRED` | `POST /kyc/documents` | Remove the call; use `/driver-documents` |
| `409` | `IDENTITY_LOCKED_AFTER_KYC_APPROVAL` | `PUT /me` | Nothing was saved; identity is locked |
| `409` | `DRIVER_PROFILE_FIELD_LOCKED` | `PATCH /profile/me` | Legal name is locked; make it read-only |
| `409` | `CONFLICT` | registration, documents | State does not allow it (submitted/completed/suspended/file already submitted) |
| `400` | `NO_FILE`, `INVALID_FILE_TYPE`, `INVALID_FILE_CONTENT` | upload | Missing, disallowed or mislabelled file |
| `400` | `UNKNOWN_FILE` | submit document | Not your upload for this type and side |
| `400` | `UPLOAD_EXPIRED` | submit document | Upload again |
| `409` | `LEGACY_FILE` | download link | Open `legacyUrl` |
| `413` | `FILE_TOO_LARGE` | upload | Over 10 MB |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | documents | Try later |

## 13. Legacy KYC submission (retired)

The old all-at-once submission at `/api/v1/kyc/documents` is **retired**: it answers
`410 ENDPOINT_RETIRED`. Upload each file with `POST /api/v1/driver-documents/uploads`, then submit the
version with `POST /api/v1/driver-documents` (section 8). `GET /api/v1/kyc/documents/me` still reads old
records.
