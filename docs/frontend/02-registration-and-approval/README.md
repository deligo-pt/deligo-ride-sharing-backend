# 02 — Registration and Approval

This folder covers the four registration and approval journeys:

1. Customer authentication, profile and contact verification.
2. Driver self-registration, private documents, submission, Admin review and KYC.
3. TVDE Operator sign-up, onboarding, documents, signing, submission and Admin review.
4. Admin and Super Admin review screens for both.

Shared headers, tokens, cookies and error codes are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md). Authentication flows are in
[01-authentication-and-sessions](../01-authentication-and-sessions/README.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Admin and Super Admin: reviewing registrations](admin-and-super-admin-reviewing-registrations.md) | Admin panel: Driver registration queue, private documents, KYC, Operator review, block/unblock |
| [Customer: authentication, profile and contact verification](customer-authentication-profile-and-contact-verification.md) | Customer app: OTP/social sign-in, profile, contact verification |
| [Driver app: registration from sign-up to approval](driver-app-registration-from-signup-to-approval.md) | Driver app: registration draft, address, five documents, submit, rejection and approval |
| [TVDE Operator panel: sign-up and onboarding](tvde-operator-panel-signup-and-onboarding.md) | Operator panel: business, location, bank, documents, signing and submission |

## 2. The four status models

| Status | Question | Values |
|---|---|---|
| `user.status` | May this account be used? | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `registration.status` | Is the Driver application handed in? | `DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED` |
| `kycStatus` | Is the Driver identity approved? | `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED` |
| `operator.status` | Is the Operator approved? | `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED`, `DEACTIVATED` |

Completing a Driver registration does not approve KYC. Approving KYC does not complete the
registration. Neither makes the Driver eligible for rides.

## 3. End-to-end order

### Driver and Admin

```text
Driver: sign up and verify email
Driver: GET /driver-registrations/me
Driver: upload avatar, PUT personal details + address
Driver: upload 5 private documents, submit each
Driver: POST /driver-registrations/me/submit
Admin:  GET /driver-registrations?status=SUBMITTED
Admin:  GET /driver-registrations/:id
Admin:  GET /driver-documents/records/pending
Admin:  PATCH /driver-documents/records/:recordId/review (five times)
Admin:  PATCH /driver-registrations/:id/complete
Admin:  PATCH /kyc/profiles/:driverProfileId/review
Driver: gets KYC notification; checks eligibility separately
```

### Operator and Admin

```text
Operator: sign up and verify email
Operator: GET /operator/onboarding/status
Operator: PATCH business, location, bank
Operator: upload private documents, then PATCH /operator/onboarding/documents with their keys
Operator: POST /operator/onboarding/submit
Admin:    GET /kyc/pending?role=TVDE_OPERATOR
Admin:    PATCH /kyc/:userId/accept-user or /reject-user
Admin:    PATCH /kyc/operators/:userId/licence-expiry
Operator: PATCH /operator/licence                                   (later renewals, APPROVED only)
Admin:    PATCH /kyc/operators/licence-renewals/:requestId/review
```

## 4. Endpoint map

### Driver registration

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/driver-registrations/me` | Driver |
| PUT | `/api/v1/driver-registrations/me` | Driver |
| POST | `/api/v1/driver-registrations/me/submit` | Driver |
| POST | `/api/v1/driver-registrations/me/cancel` | Driver |
| GET | `/api/v1/driver-registrations` | Admin |
| GET | `/api/v1/driver-registrations/:id` | Admin |
| PATCH | `/api/v1/driver-registrations/:id/complete` | Admin |

### Driver documents

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/driver-documents/uploads` | Driver |
| POST | `/api/v1/driver-documents` | Driver |
| GET | `/api/v1/driver-documents/me` | Driver |
| GET | `/api/v1/driver-documents/me/history` | Driver |
| GET | `/api/v1/driver-documents/files/:fileId/download-url` | Driver or Admin |
| GET | `/api/v1/driver-documents/drivers/:driverProfileId` | Admin |
| GET | `/api/v1/driver-documents/records/pending` | Admin |
| PATCH | `/api/v1/driver-documents/records/:recordId/review` | Admin |
| PATCH | `/api/v1/driver-documents/records/:recordId/reconcile` | Admin |

### KYC review

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/kyc/pending` | Admin |
| GET | `/api/v1/kyc/profiles/pending` | Admin |
| PATCH | `/api/v1/kyc/profiles/:driverProfileId/review` | Admin |
| PATCH | `/api/v1/kyc/:id/accept-user` | Admin |
| PATCH | `/api/v1/kyc/:id/reject-user` | Admin |
| PATCH | `/api/v1/kyc/:id/block-user` | Admin |
| PATCH | `/api/v1/kyc/:id/unblock-user` | Admin |
| PATCH | `/api/v1/kyc/operators/:id/licence-expiry` | Admin |
| GET | `/api/v1/kyc/operators/licence-renewals` | Admin |
| PATCH | `/api/v1/kyc/operators/licence-renewals/:requestId/review` | Admin |

### Operator onboarding

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/operator/onboarding/status` | Operator |
| PATCH | `/api/v1/operator/onboarding/business` | Operator |
| PATCH | `/api/v1/operator/onboarding/location` | Operator |
| PATCH | `/api/v1/operator/onboarding/bank` | Operator |
| PATCH | `/api/v1/operator/onboarding/documents` | Operator |
| POST | `/api/v1/operator/onboarding/submit` | Operator |
| PATCH | `/api/v1/operator/licence` | Operator |

### Customer profile

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/profile/me` | Any |
| PATCH | `/api/v1/profile/me` | Customer or Driver |
| POST | `/api/v1/profile/me/contact/request-otp` | Customer |
| POST | `/api/v1/profile/me/contact/verify-otp` | Customer |

## 5. Supporting legacy routes

These still work but are not the recommended path for new screens:

| Method | Path | Use |
|---|---|---|
| GET | `/api/v1/kyc/status` | Old KYC status |
| GET | `/api/v1/kyc/documents/me` | Old Driver document row |
| GET | `/api/v1/kyc/documents/pending` | Old Admin pending list |
| GET | `/api/v1/kyc/documents/all` | Old Admin all list |
| PATCH | `/api/v1/kyc/documents/:id/review` | Old document-set review |

The old KYC submission (POST to `/api/v1/kyc/documents`) is **retired** and answers
`410 ENDPOINT_RETIRED`. Use `/driver-documents` for Driver document screens.
