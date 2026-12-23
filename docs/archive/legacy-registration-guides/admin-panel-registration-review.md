# Admin and Super Admin Panel: Reviewing Registrations

For the Admin panel developer. All paths start with `/api/v1`. Headers, tokens, the response envelope and common errors are in [shared-auth-and-errors.md](shared-auth-and-errors.md).

The `ADMIN` role alone grants nothing: each endpoint needs an `admin:*` permission (table below), and an `ADMIN` without it gets `403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes every permission check. Only a `SUPER_ADMIN` can invite administrators or change another administrator's status.

## Permissions and step-up

"Step-up" means the request also needs the `X-Step-Up-Token` header with that scope, for `SUPER_ADMIN` too (section 1).

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /driver-registrations`, `GET /driver-registrations/:id` | `admin:driver:view` or `admin:driver:registration-review` | `SENSITIVE_PROFILE_UPDATE` only for an `ADMIN` with `registration-review` but not `driver:view` |
| `PATCH /driver-registrations/:id/complete` | `admin:driver:registration-review` | `SENSITIVE_PROFILE_UPDATE` |
| `GET /driver-documents/drivers/:driverProfileId`, `/driver-documents/records/pending` | `admin:driver-document:view` | none |
| `GET /driver-documents/files/:fileId/download-url` | `admin:driver-document:download` | `SENSITIVE_DATA_ACCESS` |
| `PATCH /driver-documents/records/:recordId/review`, `.../reconcile` | `admin:driver-document:verify` | none |
| `GET /kyc/pending`, `/kyc/profiles/pending`, `/kyc/documents/pending`, `/kyc/documents/all` | `admin:driver-document:view` (also for the Operator queue) | none |
| `PATCH /kyc/profiles/:driverProfileId/review`, `/kyc/documents/:id/review` | `admin:driver-document:verify` | none |
| `PATCH /kyc/:userId/accept-user` | Driver: `admin:driver-document:verify`; Operator: `admin:operator:approve` | Operator: `SENSITIVE_PROFILE_UPDATE` |
| `PATCH /kyc/:userId/reject-user` | Driver: `admin:driver-document:verify`; Operator: `admin:operator:reject` | none |
| `PATCH /kyc/:userId/block-user` | `admin:driver:suspend` or `admin:operator:suspend` | `ACCOUNT_SECURITY_CHANGE` |
| `PATCH /kyc/:userId/unblock-user` | `admin:driver:reactivate` or `admin:operator:reactivate` | Operator: `ACCOUNT_SECURITY_CHANGE` |
| `PATCH /kyc/operators/:userId/licence-expiry`, `/kyc/operators/licence-renewals/:requestId/review` | `admin:operator:approve` | `SENSITIVE_PROFILE_UPDATE` |
| `GET /kyc/operators/licence-renewals` | `admin:operator:view` | none |
| `GET /kyc/operators/.../download-url` | `admin:operator:review` | none |
| `GET /users` | `admin:user:view` | none |
| `PATCH /users/:userId/status` | By target role: `admin:<customer\|driver\|operator\|fleet-manager>:<suspend\|reactivate\|deactivate>`; deactivating a Fleet Manager is `admin:user:deactivate`; administrators are `admin:account:manage-status` | Depends on the action |
| Vehicle, association and Fleet Manager actions | Section 3 | Vehicle document download: `SENSITIVE_DATA_ACCESS`; association suspend/terminate: `ACCOUNT_SECURITY_CHANGE` |

## 1. Administrator accounts

### Sign in (two steps)

1. `POST /auth/login` with header `X-Auth-Portal: admin` (or `POST /auth/admin/login`)

   ```json
   { "email": "superadmin@deligo.test", "password": "<password>" }
   ```

   `200` returns **no tokens and sets no cookie**. `data` is either `{ "mfaRequired": true, "mfaChallengeToken", "methods": ["TOTP"] }` or, on first sign-in, `{ "mfaRequired": true, "mfaEnrollmentToken", "enrollmentRequired": true }`. `401` wrong credentials; `403` not an administrator or not active.

2. Either:
   - `POST /auth/login/mfa` with `{ "mfaChallengeToken", "code" }` (6 digits) or `{ "mfaChallengeToken", "recoveryCode" }`. `200`: `data.user` and `data.tokens`. The refresh cookie is `rt_admin`.
   - First time: `POST /security/mfa/setup` `{ "mfaEnrollmentToken" }` returns `{ method, secret, otpauthUrl }` (show as QR code); then `POST /security/mfa/verify` `{ "mfaEnrollmentToken", "code" }` returns `recoveryCodes` (10, shown once), `user` and `tokens`.

`401 AUTH_MFA_INVALID` wrong or used code; `429` after 5 attempts in 15 minutes; `401 UNAUTHORIZED` the challenge (5 minutes) or enrolment token (10 minutes) expired, so start again. An admin session ends after 15 minutes without a request or 8 hours after sign-in (server defaults).

### Step-up

`POST /auth/step-up` `{ "scope": "SENSITIVE_DATA_ACCESS", "code": "482913" }` returns `{ "stepUpToken", "expiresIn": 300 }`. Send it as `X-Step-Up-Token`. It works for one scope, in this session, for 5 minutes. A protected call without it is `403 AUTH_STEP_UP_REQUIRED`; with a wrong or expired one, `403 AUTH_STEP_UP_INVALID`. Ask for the code, get a token and retry once. More detail: [admin authentication guide](<../../../Implementation guide for frontend/01-authentication-and-sessions/admin-authentication-and-invitations.md>).

Recovery: `POST /auth/forgot-password` `{ email }`, then `POST /auth/reset-password` `{ resetSessionId, otp, password }`, both with `X-Auth-Portal: admin`. `resetSessionId` is in `data.result`.

### Invitations (there is no sign-up)

| Method and path | Body | Result |
|---|---|---|
| `POST /auth/admin/create` (`SUPER_ADMIN` only, step-up `ADMIN_PERMISSION_CHANGE`) | `{ firstName, lastName, email, role }`, `role` is `ADMIN` (default) or `SUPER_ADMIN` | `201` `data.user`. `403` caller is an `ADMIN`, `409` e-mail taken, `500 EMAIL_DELIVERY_FAILED` |
| `POST /auth/admin/set-password` (public) | `{ token, password }` | `200`, account `ACTIVE`. `400` invalid or expired link |
| `POST /auth/admin/resend-invite` (public) | `{ email }` | Always the same `200`. 60-second cooldown |

The e-mail links to `<ADMIN_FRONTEND_URL>/set-password?token=...`. The panel needs that page. The token lasts 24 hours and works once.

## 2. Reviewing a Driver

Work in this order:

1. Open the registration queue.
2. Open a registration.
3. Open the documents, view each file, approve or reject each one.
4. **Complete** the registration.
5. **Decide KYC.**

Steps 4 and 5 are separate buttons. Keep this order: approving KYC first locks the Driver's identity fields before you have checked them.

### 2.1 `GET /driver-registrations`

Query: `status` (`DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED`), `method` (`SELF`, `OPERATOR_INVITED`), `page` (1), `limit` (20, max 100). `status=SUBMITTED` is oldest submission first; otherwise newest first.

`data.items[]`: `id`, `method`, `status`, `submittedAt`, `completedAt`, `createdAt`, `updatedAt`, `driverProfileId`, `driver` (`userId`, `firstName`, `lastName`, `email`, `phone`, `kycStatus`). Plus `meta`.

### 2.2 `GET /driver-registrations/:id`

`data`: `registration`, `identityLocked`, `kycStatus`, `personalInfo` (name, contacts, photo, `dateOfBirth`, `nationality`, `nif`, `imtDriverRegistrationNumber`), `address`, `checklist`, `documents[]` (`type`, `state`), and:

| Field | Meaning |
|---|---|
| `driverProfileId`, `userId` | Needed by the document and KYC routes |
| `accountStatus` | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `legacyDocumentStatus` | Status of the document set (section 2.5), or `null` |
| `completion.ready` | Whether *complete* will succeed |
| `completion.missingItems[]` | Why not. Path `kyc` means the document set is rejected or suspended |

`documents[].state`: `VERIFIED`, `PENDING`, `MISSING`, `REJECTED`, `EXPIRED`, `EXPIRY_MISSING`, `RECONCILIATION_REQUIRED`.

### 2.3 Documents

Types: `DRIVING_LICENCE`, `IDENTITY_DOCUMENT` (both `FRONT` and `BACK`), `DRIVER_SELFIE`, `PROOF_OF_ADDRESS`, `TAX_ID` (`SINGLE`).

| Method and path | Use |
|---|---|
| `GET /driver-documents/drivers/:driverProfileId?type=&reconciliationRequired=true&page=&limit=` | Every version of one Driver's documents. `limit` 50, max 100. `data`: `driverProfileId`, `userId`, `items[]` |
| `GET /driver-documents/records/pending?page=&limit=` | Queue of private documents awaiting review across all Drivers, oldest first. `limit` 20. `data.items[]` include `userId` |

A record: `id`, `type`, `version`, `status`, `isCurrent`, `isExpired`, `acceptedInReview`, `documentNumber`, `issuedAt`, `expiresAt`, `submittedAt`, `reviewedAt`, `rejectionReason`, `files[]`, and on the per-Driver list also `uploadedById`, `reviewedById`, `reconciliationRequired`, `reconciliationReason`.

Record `status`: `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED`.

`expiresAt` is what the Driver typed. Check it against the image before approving.

#### Viewing a private file

`GET /driver-documents/files/:fileId/download-url` (`fileId` = `files[].id`). `data`: `{ url, expiresAt }`.

- The link lasts 120 seconds by default. Request it when the file is opened.
- Use it exactly as returned, without your `Authorization` header. Images open inline; PDFs download.
- Do not store, log or share it. Admin requests for links are audited.
- On the per-Driver list, `files[].storage` says `PRIVATE` or `LEGACY`; for `LEGACY` open `legacyUrl` (asking for a link is `409 LEGACY_FILE`). The pending queue's files carry no `storage` field and are private.
- Older lists (section 2.5) show `private-document:<fileId>` in `...Url` fields. It is not a link: strip the prefix and request a link for that id.

#### Approve or reject one document

`PATCH /driver-documents/records/:recordId/review`

```json
{ "decision": "APPROVED" }
```

```json
{ "decision": "REJECTED", "rejectionReason": "The photo is unreadable" }
```

`rejectionReason` (5 to 500 characters) is required to reject. `200`: `data.record`, `data.outcome` (`APPLIED` or `UNCHANGED`). The Driver is notified.

- Approving makes that version current and `VERIFIED`. It does **not** approve KYC.
- Rejecting an onboarding Driver's document with no verified version of that type sets `kycStatus: REJECTED`. The Driver stays signed in.
- Private documents only. Older ones are reviewed through the KYC routes (`409`).
- `409` also for: not awaiting review, a newer version exists, expired, missing a side or expiry date, flagged for reconciliation, account or documents suspended.

#### Reconcile a flagged older document

`PATCH /driver-documents/records/:recordId/reconcile`, after checking it. Send at least `{}`; optional `reconciliationNote`, `documentNumber`, `issuedAt`, `expiresAt`. `data`: `outcome`, `record`, `legacyRowUpdated`.

### 2.4 `PATCH /driver-registrations/:id/complete`

No body. Needs `status: SUBMITTED`, all personal and address fields, and all five documents `VERIFIED`. `200` with `outcome`. It changes the registration only and sends no notification.

Errors: `404`; `409 CONFLICT` (not submitted, Operator-invited, account suspended); `422 REGISTRATION_INCOMPLETE` with the gaps.

**To send an application back** there is no "reject registration" endpoint: reject a document, or reject KYC. Either reopens the registration for the Driver.

### 2.5 Decide KYC

Pick one of these routes. They lead to the same states.

| Method and path | Id | Body |
|---|---|---|
| `PATCH /kyc/profiles/:driverProfileId/review` | Driver profile | `{ "kycStatus": "APPROVED" \| "REJECTED", "rejectionReason", "reviewNote" }` |
| `PATCH /kyc/:userId/accept-user` | User | none |
| `PATCH /kyc/:userId/reject-user` | User | `{ "rejectionReason" }` |
| `PATCH /kyc/documents/:id/review` | Document set (`document.id`) | `{ "verificationStatus": "APPROVED" \| "REJECTED" \| "SUSPENDED" \| "TEMPORARILY_BLOCKED", "rejectionReason", "reviewNote" }` |

`rejectionReason` (5 to 500) is required for every decision except approval. `reviewNote` is optional (500).

| Decision | Account | `kycStatus` | Document set | Sessions |
|---|---|---|---|---|
| Approve | `ACTIVE` | `APPROVED` | `APPROVED` | Kept |
| Reject | `PENDING_VERIFICATION` | `REJECTED` | `REJECTED` | **Ended** |
| Suspend or block | `SUSPENDED` | `SUSPENDED` | `SUSPENDED` or `TEMPORARILY_BLOCKED` | Ended |

| Status | When |
|---|---|
| 400 | No documents submitted yet (the set exists only once all five are on file). On the document-set route, also "already approved/rejected" |
| 409 | Account suspended or deactivated: unblock first |
| 409 | Approving while a private document is not verified or has expired: review each one first |
| 409 | Approving a rejected submission: the Driver must resubmit |
| 409 | Rejecting an already approved Driver: block instead |

Hide *Reject* for an approved Driver. Approval does not make the Driver eligible for rides: an Operator association and an approved vehicle are also needed.

### 2.6 Older queues

| Path | Returns |
|---|---|
| `GET /kyc/pending?role=DRIVER&page=&limit=` | `data.items[]`: user with `driverProfile` (including `document`), when `kycStatus` is `UNDER_REVIEW` or `PENDING_DOCS` |
| `GET /kyc/profiles/pending` | `data.count`, `data.profiles[]` |
| `GET /kyc/documents/pending`, `GET /kyc/documents/all` | Arrays of Drivers with their document set |

## 3. Reviewing a TVDE Operator

Operators are reviewed as a whole, not document by document.

1. `GET /kyc/pending?role=TVDE_OPERATOR`: Operators in `SUBMITTED` or `UNDER_REVIEW`. `data.items[].tvdeOperatorProfile` has `tradingName`, `legalCompanyName`, `imtLicenceNumber`, `licenceExpiresAt`, `nif`, `contactEmail`, `contactPhone`, `status`, `submittedAt`, `photoUrl` and `documents[]` (`type`, `fileUrl`, `version`, `status`, `expiresAt`).
2. Open each document with `GET /kyc/operators/documents/:documentId/download-url` (the signature: `GET /kyc/operators/:userId/signature/download-url`). `fileUrl` is a private key, not a link; every link issued is audited.
3. Check the IMT licence certificate and record its expiry (below). Approval needs it.
4. `PATCH /kyc/:userId/accept-user`, or `PATCH /kyc/:userId/reject-user` with `{ "rejectionReason" }`.

| Decision | Operator | Account | Documents |
|---|---|---|---|
| Accept | `APPROVED` | `ACTIVE` | Current ones `VERIFIED` |
| Reject | `REJECTED` | `PENDING_VERIFICATION` | Submitted ones `REJECTED` |

`400` if the Operator has not submitted (`DRAFT`); `409` if the account is suspended or deactivated. Approval also answers `409` with `OPERATOR_NOT_AWAITING_REVIEW` (status is not `SUBMITTED` or `UNDER_REVIEW`), `OPERATOR_LICENCE_INVALID` (no licence number or unexpired expiry date) or `OPERATOR_DOCUMENTS_INCOMPLETE` (a required document is missing, rejected or expired; see `errorSources`).

The API gives the Admin no view of an Operator's address or bank details, and no list of approved Operators: keep the queue item while reviewing.

### Vehicles, associations and Fleet Managers

| Action | Request | Permission |
|---|---|---|
| Open a vehicle document | `GET /vehicles/:id/documents/:documentId/download-url?reason=...` | `admin:vehicle-document:download` |
| Suspend an association | `PATCH /associations/:id/suspend` `{ "reason" }` | `admin:association:suspend` (new) |
| Terminate an association | `PATCH /associations/:id/terminate` `{ "reason" }` | `admin:association:terminate` (new) |
| List Fleet Managers | `GET /admin/fleet-managers` | `admin:fleet-manager:view` |
| Suspend or reactivate one | `PATCH /admin/fleet-managers/:memberId/suspend`, `/reactivate` | `admin:fleet-manager:suspend`, `:reactivate` |

The two association codes are new: grant them to the administrators who need them. Vehicle reviews and status changes, and these actions, are written to the audit log.

### IMT licence expiry (Admin only)

`PATCH /kyc/operators/:userId/licence-expiry`

```json
{ "licenceExpiresAt": "2030-06-30T00:00:00Z" }
```

`data`: `operator`, `previousLicenceExpiresAt`, `warning`. Show `warning` when set: a past date blocks dispatch for every Driver of this Operator. `400` for a `DRAFT` Operator; unknown fields are `422`.

## 4. Blocking and account status

| Method and path | Notes |
|---|---|
| `PATCH /kyc/:userId/block-user` | Driver or Operator. Ends all sessions. `400` already blocked, `403` yourself |
| `PATCH /kyc/:userId/unblock-user` | Restores the previous state. `400` not blocked. Show `note` if returned: a Driver may be sent back to review |
| `GET /users?role=DRIVER\|CUSTOMER&status=&page=&limit=` | `data.users[]`. Without `role` it lists every role |
| `PATCH /users/:userId/status` | `{ "status": "ACTIVE" \| "SUSPENDED" \| "DEACTIVATED", "reason" }` |

On `PATCH /users/:userId/status`:

- `ACTIVE` only lifts a suspension or deactivation. It never approves a pending account (`400`).
- Only a `SUPER_ADMIN` can change an administrator. Nobody can change their own status, and the last active Super Admin cannot be suspended (`403`).

## 5. Errors on review screens

| Status | `code` | What to do |
|---|---|---|
| 403 | `RBAC_PERMISSION_DENIED` | Missing `admin:*` permission: hide or disable the action |
| 403 | `AUTH_STEP_UP_REQUIRED`, `AUTH_STEP_UP_INVALID` | Step up (section 1) and retry once |
| 409 | `CONFLICT` | The state changed or does not allow it. Show `message` and reload |
| 422 | `REGISTRATION_INCOMPLETE` | List `errorSources` |
| 422 | `VALIDATION_ERROR` | Field errors, for example a short rejection reason |
| 409 | `LEGACY_FILE` | Open `legacyUrl` |
| 404 | `NOT_FOUND` | No such registration, profile, record or file |
| 503 | `PRIVATE_STORAGE_UNAVAILABLE` | Private files are unavailable; try later |
| 429 | `RATE_LIMIT_EXCEEDED` | More than 60 download links a minute |
