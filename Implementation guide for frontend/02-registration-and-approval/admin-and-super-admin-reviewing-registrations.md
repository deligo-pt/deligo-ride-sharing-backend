# Admin and Super Admin Panel: Reviewing Registrations

For the Admin panel developer. All paths start with `/api/v1`. Shared headers, cookies and errors are
in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

The `ADMIN` role alone grants nothing: each endpoint needs an `admin:*` permission, and an `ADMIN`
without it gets `403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes every permission check. Only a
`SUPER_ADMIN` can invite administrators or change another administrator's status.

## Permissions and step-up

"Step-up" means the request also needs `X-Step-Up-Token` with that scope, for `SUPER_ADMIN` too. See
[step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up).

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /driver-registrations`, `GET /driver-registrations/:id` | `admin:driver:view` or `admin:driver:registration-review` | `SENSITIVE_PROFILE_UPDATE` only for an `ADMIN` who has `registration-review` but not `driver:view` |
| `PATCH /driver-registrations/:id/complete` | `admin:driver:registration-review` | `SENSITIVE_PROFILE_UPDATE` |
| `GET /driver-documents/drivers/:driverProfileId`, `GET /driver-documents/records/pending` | `admin:driver-document:view` | none |
| `GET /driver-documents/files/:fileId/download-url` | `admin:driver-document:download` | `SENSITIVE_DATA_ACCESS` |
| `PATCH /driver-documents/records/:recordId/review`, `.../reconcile` | `admin:driver-document:verify` | none |
| `GET /kyc/pending`, `/kyc/profiles/pending`, `/kyc/documents/pending`, `/kyc/documents/all` | `admin:driver-document:view` (also for the Operator queue) | none |
| `PATCH /kyc/profiles/:driverProfileId/review`, `/kyc/documents/:id/review` | `admin:driver-document:verify` | none |
| `PATCH /kyc/:userId/accept-user` | Driver: `admin:driver-document:verify`; Operator: `admin:operator:approve` | Operator: `SENSITIVE_PROFILE_UPDATE` |
| `PATCH /kyc/:userId/reject-user` | Driver: `admin:driver-document:verify`; Operator: `admin:operator:reject` | none |
| `PATCH /kyc/:userId/block-user` | `admin:driver:suspend` or `admin:operator:suspend` | `ACCOUNT_SECURITY_CHANGE` |
| `PATCH /kyc/:userId/unblock-user` | `admin:driver:reactivate` or `admin:operator:reactivate` | Operator: `ACCOUNT_SECURITY_CHANGE` |
| `PATCH /kyc/operators/:userId/licence-expiry`, `PATCH /kyc/operators/licence-renewals/:requestId/review` | `admin:operator:approve` | `SENSITIVE_PROFILE_UPDATE` |
| `GET /kyc/operators/licence-renewals` | `admin:operator:view` | none |
| `GET /kyc/operators/.../download-url` (document, renewal, signature) | `admin:operator:review` | none |
| `GET /users` | `admin:user:view` | none |
| `PATCH /users/:userId/status` | Depends on the target's role and the new status, see section 8 | see section 8 |

## 1. Review order

```text
1. Open GET /driver-registrations?status=SUBMITTED
2. Open GET /driver-registrations/:id
3. Open the private documents, view each file, approve or reject each one
4. Complete the registration
5. Decide KYC
```

Steps 4 and 5 are separate buttons. Keep this order. Approving KYC first locks the Driver's identity
fields before you have checked them.

## 2. Administrator sign-in and invitations

The complete auth flow is in
[admin-authentication-and-invitations.md](../01-authentication-and-sessions/admin-authentication-and-invitations.md).

| Action | Method and path | Notes |
|---|---|---|
| Sign in, step 1 | `POST /api/v1/auth/admin/login` | Or `/auth/login` + `X-Auth-Portal: admin`. Returns an MFA challenge or an enrolment requirement, **not tokens** |
| Sign in, step 2 | `POST /api/v1/auth/login/mfa` | `{ mfaChallengeToken, code }` returns `user` and `tokens` |
| First-time enrolment | `POST /api/v1/security/mfa/setup`, then `/verify` | Instead of step 2 when `enrollmentRequired` |
| Step-up | `POST /api/v1/auth/step-up` | `{ scope, code }` returns `stepUpToken` for `X-Step-Up-Token` |
| Invite | `POST /api/v1/auth/admin/create` | `SUPER_ADMIN` only, step-up `ADMIN_PERMISSION_CHANGE`; `{ firstName, lastName, email, role }`; role `ADMIN` or `SUPER_ADMIN` |
| Set password | `POST /api/v1/auth/admin/set-password` | Public; `{ token, password }` |
| Resend invite | `POST /api/v1/auth/admin/resend-invite` | Public; generic `200` |

An `ADMIN` calling invite is `403 RBAC_PERMISSION_DENIED`. A duplicate email is `409`. A failed
invitation email is `500 EMAIL_DELIVERY_FAILED`.

## 3. Driver registration queue

### `GET /api/v1/driver-registrations`

Query:

| Field | Rules |
|---|---|
| `status` | `DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED` |
| `method` | `SELF`, `OPERATOR_INVITED` |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 20 |

Ordering:

- `status=SUBMITTED`: oldest submission first, so the queue is fair.
- Otherwise: newest first.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Registrations retrieved",
  "data": {
    "items": [
      {
        "id": "r1...",
        "method": "SELF",
        "status": "SUBMITTED",
        "submittedAt": "2026-12-10T09:00:00.000Z",
        "completedAt": null,
        "createdAt": "2026-12-09T15:00:00.000Z",
        "updatedAt": "2026-12-10T09:00:00.000Z",
        "driverProfileId": "d1...",
        "driver": {
          "userId": "u1...",
          "firstName": "Ana",
          "lastName": "Silva",
          "email": "ana@example.com",
          "phone": null,
          "kycStatus": "UNDER_REVIEW"
        }
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

`data.items[]` has the registration summary plus `driverProfileId` and `driver`.

### `GET /api/v1/driver-registrations/:id`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Registration retrieved",
  "data": {
    "registration": {
      "id": "r1...",
      "method": "SELF",
      "status": "SUBMITTED",
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "completedAt": null,
      "createdAt": "2026-12-09T15:00:00.000Z",
      "updatedAt": "2026-12-10T09:00:00.000Z"
    },
    "identityLocked": false,
    "kycStatus": "UNDER_REVIEW",
    "personalInfo": {
      "firstName": "Ana",
      "lastName": "Silva",
      "email": "ana@example.com",
      "phone": null,
      "profilePicture": "https://files.example.com/avatars/ana.jpg",
      "dateOfBirth": "1990-05-20",
      "nationality": "PT",
      "nif": "123456789",
      "imtDriverRegistrationNumber": "IMT-12345"
    },
    "address": {
      "streetName": "Rua Augusta",
      "buildingNumber": "12A",
      "addressLine2": null,
      "postalCode": "1100-053",
      "city": "Lisboa",
      "municipality": "Lisboa",
      "district": "Lisboa",
      "countryCode": "PT"
    },
    "checklist": {
      "personalInfoComplete": true,
      "addressComplete": true,
      "documentsComplete": true,
      "missingItems": []
    },
    "documents": [
      { "type": "DRIVING_LICENCE", "state": "VERIFIED" },
      { "type": "IDENTITY_DOCUMENT", "state": "PENDING" },
      { "type": "DRIVER_SELFIE", "state": "PENDING" },
      { "type": "PROOF_OF_ADDRESS", "state": "PENDING" },
      { "type": "TAX_ID", "state": "PENDING" }
    ],
    "driverProfileId": "d1...",
    "userId": "u1...",
    "accountStatus": "PENDING_VERIFICATION",
    "legacyDocumentStatus": null,
    "completion": {
      "ready": false,
      "missingItems": [
        {
          "path": "documents.IDENTITY_DOCUMENT",
          "message": "IDENTITY_DOCUMENT is still awaiting verification"
        }
      ]
    }
  }
}
```

`editable` is intentionally omitted for Admin responses. The fields you need for the review routes
are `driverProfileId`, `userId`, `accountStatus`, `legacyDocumentStatus` and `completion`.

`documents[].state`: `VERIFIED`, `PENDING`, `MISSING`, `REJECTED`, `EXPIRED`, `EXPIRY_MISSING`,
`RECONCILIATION_REQUIRED`.

`completion.ready` tells you whether *Complete* will succeed. `completion.missingItems[]` says why.
A `path` of `kyc` means the document set is rejected or suspended.

### `PATCH /api/v1/driver-registrations/:id/complete`

No body.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Registration completed",
  "data": {
    "outcome": "APPLIED",
    "registration": {
      "id": "r1...",
      "method": "SELF",
      "status": "COMPLETED",
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "completedAt": "2026-12-10T10:00:00.000Z",
      "createdAt": "2026-12-09T15:00:00.000Z",
      "updatedAt": "2026-12-10T10:00:00.000Z"
    },
    "identityLocked": false,
    "kycStatus": "UNDER_REVIEW",
    "personalInfo": {},
    "address": {},
    "checklist": {},
    "documents": [],
    "driverProfileId": "d1...",
    "userId": "u1...",
    "accountStatus": "PENDING_VERIFICATION",
    "legacyDocumentStatus": null,
    "completion": { "ready": true, "missingItems": [] }
  }
}
```

The sample abbreviates `personalInfo`, `address`, `checklist` and `documents`; the real response
contains the full objects from the detail endpoint.

Requirements:

- registration `status: SUBMITTED`;
- all personal fields and address present;
- all five documents `VERIFIED`.

Errors:

| Status | `code` | Cause |
|---|---|---|
| `404` | `NOT_FOUND` | Registration or Driver profile missing |
| `409` | `CONFLICT` | Not submitted, Operator-invited, account suspended/deactivated |
| `422` | `REGISTRATION_INCOMPLETE` | Gaps; read `errorSources` |

Completing changes the registration only. It sends no notification and does not approve KYC.

> There is no "reject registration" endpoint. To send an application back, reject a document or
> reject KYC. Either reopens the registration for the Driver.

## 4. Private Driver documents

### 4.1 Per-Driver list

`GET /api/v1/driver-documents/drivers/:driverProfileId?type=&reconciliationRequired=true&page=&limit=`

Query:

| Field | Rules |
|---|---|
| `type` | One `DriverDocumentType` |
| `reconciliationRequired` | `true` or `false` |
| `page` | Integer ≥ 1, default 1 |
| `limit` | 1–100, default 50 |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver documents retrieved successfully",
  "data": {
    "driverProfileId": "d1...",
    "userId": "u1...",
    "items": [
      {
        "id": "rec1...",
        "type": "DRIVING_LICENCE",
        "version": 1,
        "status": "SUBMITTED",
        "isCurrent": false,
        "isExpired": false,
        "acceptedInReview": false,
        "documentNumber": "L-1234567",
        "issuedAt": "2021-01-15T00:00:00.000Z",
        "expiresAt": "2031-12-31T00:00:00.000Z",
        "submittedAt": "2026-12-10T09:00:00.000Z",
        "createdAt": "2026-12-10T09:00:00.000Z",
        "reviewedAt": null,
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
        ],
        "driverProfileId": "d1...",
        "uploadedById": "u1...",
        "reviewedById": null,
        "reconciliationRequired": false,
        "reconciliationReason": null
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 50,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

Record `status`: `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`,
`EXPIRED`, `SUPERSEDED`.

### 4.2 Pending queue

`GET /api/v1/driver-documents/records/pending?page=&limit=`

Default limit 20, max 100, oldest first, across all Drivers.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Documents awaiting review retrieved successfully",
  "data": {
    "items": [
      {
        "id": "rec1...",
        "driverProfileId": "d1...",
        "userId": "u1...",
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
          { "id": "f1...", "role": "FRONT", "mimeType": "image/jpeg", "sizeBytes": 48213 }
        ]
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

The pending queue's files are private and carry no `storage` field. Use the file id to request a
download URL.

### 4.3 Viewing a private file

`GET /api/v1/driver-documents/files/:fileId/download-url`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Download link created",
  "data": {
    "url": "https://private-storage.example.com/...",
    "expiresAt": "2026-12-10T10:02:00.000Z"
  }
}
```

- The link lasts 120 seconds by default. Request it when the file is opened.
- Use it exactly as returned, without your `Authorization` header.
- Images open inline; PDFs download.
- Do not store, log or share it. Admin requests are audited.
- On the per-Driver list, `files[].storage` is `PRIVATE` or `LEGACY`; for `LEGACY`, open
  `legacyUrl`. A private link request for a legacy file is `409 LEGACY_FILE`.
- The pending queue's files are private.
- Older lists may show `private-document:<fileId>` in `...Url` fields. Strip the prefix and request a
  link for that id.

### 4.4 Approve or reject one document

`PATCH /api/v1/driver-documents/records/:recordId/review`

```json
{ "decision": "APPROVED" }
```

```json
{ "decision": "REJECTED", "rejectionReason": "The photo is unreadable" }
```

`rejectionReason` is required to reject and must be 5–500 characters.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reviewed",
  "data": {
    "outcome": "APPLIED",
    "record": {
      "id": "rec1...",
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
      "files": []
    },
    "legacyProjection": {
      "outcome": "PROJECTED",
      "problems": []
    }
  }
}
```

`outcome` is `APPLIED` or `UNCHANGED`. The Driver is notified when something changed. Approving makes
that version current and `VERIFIED`; it does **not** approve KYC.

Rejecting an onboarding Driver's document with no verified version of that type sets
`kycStatus: REJECTED`. The Driver stays signed in.

`409 CONFLICT` also covers:

- not awaiting review;
- a newer version exists;
- expired;
- missing a side or expiry date;
- flagged for reconciliation;
- account or documents suspended.

### 4.5 Reconcile a flagged older document

`PATCH /api/v1/driver-documents/records/:recordId/reconcile`

Send at least `{}`. Optional fields: `reconciliationNote`, `documentNumber`, `issuedAt`, `expiresAt`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Document reconciled successfully",
  "data": {
    "outcome": "APPLIED",
    "record": {},
    "legacyRowUpdated": true
  }
}
```

`outcome` can be `APPLIED` or `UNCHANGED`. `record` is the full admin representation.

## 5. Decide KYC

Pick one of these routes. They lead to the same states.

| Method and path | Id | Body |
|---|---|---|
| `PATCH /api/v1/kyc/profiles/:driverProfileId/review` | Driver profile | `{ "kycStatus": "APPROVED" \| "REJECTED", "rejectionReason?", "reviewNote?" }` |
| `PATCH /api/v1/kyc/:userId/accept-user` | User | none |
| `PATCH /api/v1/kyc/:userId/reject-user` | User | `{ "rejectionReason": "..." }` |
| `PATCH /api/v1/kyc/documents/:id/review` | Legacy document set | `{ "verificationStatus": "APPROVED" \| "REJECTED" \| "SUSPENDED" \| "TEMPORARILY_BLOCKED", ... }` |

`rejectionReason` is 5–500 characters and is required for every decision except approval.
`reviewNote` is optional, maximum 500.

### 5.1 Review by Driver profile

`PATCH /api/v1/kyc/profiles/:driverProfileId/review`

```json
{
  "kycStatus": "APPROVED",
  "reviewNote": "Identity checked against the original documents"
}
```

```json
{
  "kycStatus": "REJECTED",
  "rejectionReason": "The driving licence photo is unreadable",
  "reviewNote": "Asked the Driver to resubmit"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC reviewed successfully",
  "data": {
    "document": {
      "id": "legacy-doc-1",
      "drivingLicenseUrl": "private-document:f1...",
      "drivingLicenseExpiresAt": "2031-12-31T00:00:00.000Z",
      "verificationStatus": "APPROVED",
      "reviewNote": "Identity checked against the original documents",
      "rejectionReason": null,
      "reviewedAt": "2026-12-10T10:00:00.000Z"
    },
    "profile": {
      "id": "d1...",
      "licenseNumber": null,
      "kycStatus": "APPROVED",
      "isAvailable": false,
      "averageRating": 5,
      "totalRides": 0,
      "createdAt": "2026-12-09T15:00:00.000Z",
      "user": {
        "id": "u1...",
        "firstName": "Ana",
        "lastName": "Silva",
        "email": "ana@example.com",
        "phone": null,
        "status": "ACTIVE"
      },
      "document": {},
      "vehicle": null
    }
  }
}
```

The `document` and `profile.document` objects are the legacy `DriverDocument` row. New private
document versions are reviewed through `/driver-documents/records/:recordId/review`.

### 5.2 Accept or reject by user id

`PATCH /api/v1/kyc/:userId/accept-user` for a Driver returns:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver KYC approved successfully",
  "data": {
    "message": "Driver KYC approved successfully",
    "userId": "u1...",
    "role": "DRIVER",
    "status": "ACTIVE"
  }
}
```

`PATCH /api/v1/kyc/:userId/reject-user`

```json
{ "rejectionReason": "The identity document number does not match the NIF" }
```

returns `status: "PENDING_VERIFICATION"` for the Driver. `reconciliationRequired` and `note` may be
added after an unblock where the previous state was missing or ambiguous.

### 5.3 State effects

| Decision | Account | `kycStatus` | Document set | Sessions |
|---|---|---|---|---|
| Approve | `ACTIVE` | `APPROVED` | `APPROVED` | Kept |
| Reject | `PENDING_VERIFICATION` | `REJECTED` | `REJECTED` | **Ended** |
| Suspend or block | `SUSPENDED` | `SUSPENDED` | `SUSPENDED` or `TEMPORARILY_BLOCKED` | Ended |
| Unblock | Previous state, or `PENDING_VERIFICATION` if unknown | Previous, or `UNDER_REVIEW` | Previous, or `PENDING` | New sign-in required |

### 5.4 KYC errors

| Status | When |
|---|---|
| `400` | No documents submitted yet (the set exists only once all five are on file) |
| `400` | On the document-set route, already approved/rejected |
| `409` | Account suspended/deactivated: unblock first |
| `409` | Approving while a private document is not verified or has expired |
| `409` | Approving a rejected submission: the Driver must resubmit |
| `409` | Rejecting an already approved Driver: block instead |
| `404` | Driver/profile/document not found |

Hide *Reject* for an approved Driver. Approval does not make the Driver eligible for rides.

## 6. Older queues

| Path | Returns |
|---|---|
| `GET /api/v1/kyc/pending?role=DRIVER&page=&limit=` | Users with `driverProfile`; `kycStatus` `UNDER_REVIEW` or `PENDING_DOCS` |
| `GET /api/v1/kyc/pending?role=TVDE_OPERATOR&page=&limit=` | Operators in `SUBMITTED` or `UNDER_REVIEW` |
| `GET /api/v1/kyc/pending` | Both groups |
| `GET /api/v1/kyc/profiles/pending` | `data.count`, `data.profiles[]`; no pagination |
| `GET /api/v1/kyc/documents/pending` | Legacy array of Drivers with a pending document row |
| `GET /api/v1/kyc/documents/all` | Legacy array of Drivers with any document row |

`GET /api/v1/kyc/pending` response:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pending KYC requests retrieved successfully",
  "data": {
    "items": [
      {
        "id": "u1...",
        "firstName": "Ana",
        "lastName": "Silva",
        "email": "ana@example.com",
        "phone": null,
        "role": "DRIVER",
        "status": "PENDING_VERIFICATION",
        "driverProfile": {
          "id": "d1...",
          "licenseNumber": null,
          "licenseExpiresAt": null,
          "kycStatus": "UNDER_REVIEW",
          "document": {},
          "vehicle": null
        },
        "tvdeOperatorProfile": null
      }
    ]
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "totalPage": 1
  }
}
```

## 7. Reviewing a TVDE Operator

Operators are reviewed as a whole, not document by document.

1. `GET /api/v1/kyc/pending?role=TVDE_OPERATOR`.

`data.items[].tvdeOperatorProfile` has `tradingName`, `legalCompanyName`, `imtLicenceNumber`,
`licenceExpiresAt`, `nif`, `contactEmail`, `contactPhone`, `status`, `submittedAt`, `photoUrl` and
`documents[]` (`type`, `fileUrl`, `version`, `status`, `expiresAt`).

2. Check the IMT licence certificate and record its expiry (below).
3. `PATCH /api/v1/kyc/:userId/accept-user` or `PATCH /api/v1/kyc/:userId/reject-user`.

| Decision | Operator | Account | Documents |
|---|---|---|---|
| Accept | `APPROVED` | `ACTIVE` | Current non-expired documents `VERIFIED` |
| Reject | `REJECTED` | `PENDING_VERIFICATION` | Current submitted documents `REJECTED` |

`400` if the Operator has not submitted (`DRAFT`). `409` if the account is suspended or deactivated.

`documents[].fileUrl` is a private storage key, not a link (`photoUrl` is still a public URL). Open a
file with the routes below. The API gives the Admin no view of an Operator's address or bank details,
and no list of approved Operators. Keep the queue item while reviewing.

### Viewing Operator files

Each returns `200` `Download link issued` with `data: { url, expiresAt }`. The link is short-lived, so
request it when the user clicks, open it unchanged and do not store it. Every link is audited.
Permission: `admin:operator:review`.

| Method and path | File |
|---|---|
| `GET /api/v1/kyc/operators/documents/:documentId/download-url` | A document (`documents[].id`) |
| `GET /api/v1/kyc/operators/licence-renewals/:requestId/download-url` | The evidence of a renewal request |
| `GET /api/v1/kyc/operators/:userId/signature/download-url` | The submitted signature |

`409 LEGACY_FILE` means an older row that holds a public URL: open that URL instead. `404` means no
such file.

### IMT licence expiry (Admin only)

`PATCH /api/v1/kyc/operators/:userId/licence-expiry`

```json
{ "licenceExpiresAt": "2030-06-30T00:00:00Z" }
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Operator licence expiry updated successfully",
  "data": {
    "message": "Operator licence expiry updated successfully",
    "userId": "u4...",
    "operator": {
      "id": "o9b8...",
      "tradingName": "Deligo Urban",
      "imtLicenceNumber": "IMT-12345",
      "status": "APPROVED",
      "licenceExpiresAt": "2030-06-30T00:00:00.000Z",
      "updatedAt": "2026-12-10T10:00:00.000Z"
    },
    "previousLicenceExpiresAt": "2027-12-31T00:00:00.000Z",
    "warning": null
  }
}
```

Show `warning` when set. A past date blocks dispatch for every Driver of this Operator.

Errors: `400` for a `DRAFT` Operator; `409` if the current status does not allow the change;
unknown fields are `422`.

Entering a date here also closes any pending renewal request of that Operator as `SUPERSEDED`.

### IMT licence renewal requests (Admin only)

Approved Operators submit renewals that wait for you. Nothing changes until you approve one.

`GET /api/v1/kyc/operators/licence-renewals`

Query: `status?` (`PENDING` by default, `APPROVED`, `REJECTED`, `SUPERSEDED`), `page?`, `limit?`
(max 100). Oldest first.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Licence renewal requests retrieved successfully",
  "data": [
    {
      "id": "r1...",
      "tvdeOperatorId": "o9b8...",
      "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
      "licenceExpiresAt": "2031-12-31T00:00:00.000Z",
      "documentUrl": "operator-documents/o9b8.../IMT_LICENCE_CERTIFICATE/6f1c....pdf",
      "status": "PENDING",
      "submittedById": "u4...",
      "submittedAt": "2026-12-10T10:00:00.000Z",
      "reviewedById": null,
      "reviewedAt": null,
      "rejectionReason": null,
      "tvdeOperator": {
        "userId": "u4...",
        "tradingName": "Deligo Urban",
        "imtLicenceNumber": "IMT-12345",
        "status": "APPROVED",
        "licenceExpiresAt": "2027-12-31T00:00:00.000Z"
      }
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 }
}
```

`licenceExpiresAt` on the request is the **requested** date; the one under `tvdeOperator` is the date
in force. `documentUrl` can be `null`. It holds a private storage key: use the renewal download route
above, never the value itself.

`PATCH /api/v1/kyc/operators/licence-renewals/:requestId/review`

```json
{ "decision": "APPROVED" }
```

```json
{ "decision": "REJECTED", "rejectionReason": "The certificate does not show the new expiry date" }
```

`rejectionReason` is required when rejecting. `200` returns the reviewed request, with `message`
`Licence renewal approved` or `Licence renewal rejected`. Approval writes the dates to the Operator
and re-checks the eligibility of its Drivers. The Operator is notified either way.

| Status | Cause |
|---|---|
| `404` | No such request |
| `409` | Already closed; Operator no longer `APPROVED`; the requested date has already passed |
| `422` | Bad `requestId`, unknown field, missing `rejectionReason` |

## 8. Blocking and account status

| Method | Path | Notes |
|---|---|---|
| PATCH | `/api/v1/kyc/:userId/block-user` | Driver or Operator. Ends all sessions. `400` already blocked, `403` yourself. |
| PATCH | `/api/v1/kyc/:userId/unblock-user` | Restores the previous state. `400` not blocked. Show `note` if returned. |
| GET | `/api/v1/users?role=DRIVER\|CUSTOMER&status=&page=&limit=` | `data.users[]`; without `role` lists every role |
| PATCH | `/api/v1/users/:userId/status` | `{ "status": "ACTIVE" \| "SUSPENDED" \| "DEACTIVATED", "reason": "..." }`; `reason` optional, max 500 |

`GET /api/v1/users` response has `meta: { page, limit, total, totalPage }`. `role` accepts only
`CUSTOMER` or `DRIVER` when supplied. Without `role`, every role is listed, but the role-specific
`driverProfile`/`customerProfile` blocks are only populated when `role` is `DRIVER` or `CUSTOMER`.
Each user includes `id`, `email`, `phone`, `firstName`, `lastName`, `role`, `status`, `fcmToken`;
with `role=DRIVER`, the user also has `driverProfile` with `licenseNumber`, `kycStatus`,
`isAvailable`, `averageRating`, `totalRides` and `vehicle`.

`PATCH /api/v1/users/:userId/status` permission, by target role (`suspend` / `reactivate` /
`deactivate`):

| Target | Permission |
|---|---|
| Customer | `admin:customer:suspend` / `reactivate` / `deactivate` |
| Driver | `admin:driver:suspend` / `reactivate` / `deactivate` |
| TVDE Operator | `admin:operator:suspend` / `reactivate` / `deactivate` |
| Fleet Manager | `admin:fleet-manager:suspend` / `reactivate`, and `admin:user:deactivate` |
| Admin, Super Admin | `admin:account:manage-status` (`SUPER_ADMIN` only) |

Some of these also need step-up; handle `403 AUTH_STEP_UP_REQUIRED` with the scope for the action
(see the step-up table in the admin auth guide).

`PATCH /api/v1/users/:userId/status` rules:

- `ACTIVE` only lifts a suspension or deactivation. It never approves a pending account (`400`).
- Only a `SUPER_ADMIN` can change another administrator's status.
- Nobody can change their own status.
- The last active Super Admin cannot be suspended or deactivated (`403`).
- A Driver who leaves `ACTIVE` is switched offline and has all sessions revoked.
- A returned `note` means the Driver was sent back to review instead of `ACTIVE`.

## 9. Errors on review screens

| Status | `code` | What to do |
|---|---|---|
| `403` | `RBAC_PERMISSION_DENIED` | Missing `admin:*` permission. Hide or disable the action. |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Ask for the authenticator code, call `/auth/step-up`, retry once. |
| `409` | `CONFLICT` | The state changed or does not allow it. Show `message` and reload. |
| `422` | `REGISTRATION_INCOMPLETE` | List `errorSources`. |
| `422` | `VALIDATION_ERROR` | Field errors, for example a short rejection reason. |
| `409` | `LEGACY_FILE` | Open `legacyUrl` instead of requesting a private link. |
| `404` | `NOT_FOUND` | No such registration, profile, record or file. |
| `503` | `PRIVATE_STORAGE_UNAVAILABLE` | Private files are unavailable; try later. |
| `429` | `RATE_LIMIT_EXCEEDED` | More than 60 download links a minute. |
