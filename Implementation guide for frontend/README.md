# Implementation Guide for Frontend

This guide is for the developers building the Deligo web and mobile frontends. It describes the
current, working API in `src/modules` and is deliberately narrower than the backend's internal
documentation: it tells a client what to call, what to send, what comes back, and what to do when a
call fails.

All paths in this guide are written in full, starting with `/api/v1`. The local default is
`http://localhost:3000/api/v1`. The health check is outside the prefix: `GET /health`.

> **Source of truth:** this guide was checked against the route, validation, controller and service
> code in `src/modules/`. Where an older role guide in `docs/` disagrees with the code, this guide
> follows the code.

## 1. The four portals

The API serves four frontend portals. A portal is a group of roles that share one web origin and one
refresh-cookie name.

| Portal | Roles | `X-Auth-Portal` value | Refresh cookie | Sign-in style |
|---|---|---|---|---|
| Customer app | `CUSTOMER` | `customer` | `rt_customer` | Email/phone OTP, Google, Facebook, Apple. No password. |
| Driver app | `DRIVER` | `driver` | `rt_driver` | Email + password, confirmed by an email OTP at sign-up. |
| Operator panel | `TVDE_OPERATOR`, `FLEET_MANAGER` | `operator` | `rt_operator` | Operator: email + password sign-up. Fleet Manager: email + password, account appointed by an Operator. |
| Admin panel | `ADMIN`, `SUPER_ADMIN` | `admin` | `rt_admin` | Invitation by email, then email + password. |

`SUPER_ADMIN` satisfies every `ADMIN` route. It is still a distinct role: only a `SUPER_ADMIN` can
invite another `SUPER_ADMIN`, or change another administrator's account status.

Fleet Managers do **not** have a self-service sign-up and there is no API that creates one. An
existing Fleet Manager signs in with `POST /api/v1/auth/fleet-manager/login` and needs an `ACTIVE`
membership under an Operator; otherwise sign-in is `403`.

## 2. The API in one minute

| Item | Rule |
|---|---|
| Base path | `/api/v1` |
| JSON in / JSON out | Send `Content-Type: application/json`. Auth routes reject other body types with `415`. |
| File upload | `multipart/form-data`; `POST /api/v1/upload` requires a Bearer token. |
| Dates | ISO 8601 UTC with `Z`, for example `2030-12-31T00:00:00Z`. Offset forms are rejected by validation. |
| Access token | 15 minutes, `expiresIn: 900`. Keep it in memory. |
| Refresh token | 1 day, or 30 days with `rememberMe: true`. Browser: HttpOnly portal cookie. Native: JSON body token. |
| Refresh rotation | Every refresh replaces the refresh token. Reusing an old one revokes every session for that account. |
| Error branching | Branch on HTTP status plus `code`, never on `message`. |
| Pagination | Not uniform. See [shared-auth-and-errors.md](shared-auth-and-errors.md#7-pagination). |

## 3. Onboarding-to-eligibility lifecycle

The platform has four separate decisions that are often mistaken for one:

1. **Account status** — `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`.
2. **Registration status** — `DRAFT`, `SUBMITTED`, `COMPLETED`, `CANCELLED`.
3. **KYC status** — `NOT_SUBMITTED`, `PENDING_DOCS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED`.
4. **Eligibility** — `eligible`, `qualified`, `status`, and `reasons[]`.

Completing a registration does not approve KYC. Approving KYC does not complete a registration.
Neither makes a Driver eligible for rides. A Driver also needs an active Operator association and an
approved, assigned vehicle.

### Customer

```text
request OTP -> verify OTP -> profile created -> add name/avatar -> optional contact verification
```

### Driver

```text
sign up -> verify email OTP -> save personal details and Portuguese address
        -> upload and submit five private documents
        -> submit registration
        -> Admin verifies documents, completes registration, decides KYC
        -> Driver associates with an Operator
        -> Operator assigns an approved vehicle
        -> GET /drivers/me/eligibility
        -> go online
```

### TVDE Operator

```text
sign up -> verify email OTP -> save business, location and bank details
        -> upload documents -> accept terms and sign -> submit
        -> Admin reviews the Operator as a whole
        -> record/renew IMT licence dates
        -> invite Drivers and manage associations
        -> create vehicles, submit them, Admin approves
        -> assign Drivers to vehicles
```

### Admin / Super Admin

```text
sign in -> invite other administrators
        -> review Driver registrations and private documents
        -> complete registrations and decide Driver KYC
        -> review Operators and record IMT licence expiry
        -> oversee associations, vehicles, assignments and eligibility
        -> manage users, support, safety and reports
```

## 4. Read in this order

### Shared reference

| Guide | Use |
|---|---|
| [Shared authentication and errors](shared-auth-and-errors.md) | Base URL, headers, portals, cookies, tokens, envelopes, pagination, errors, private downloads, local accounts |

### 01 — Authentication and sessions

| Guide | Use |
|---|---|
| [Folder index](01-authentication-and-sessions/README.md) | All auth endpoints and the session model |
| [Customer authentication](01-authentication-and-sessions/customer-authentication.md) | OTP and social sign-in for customers |
| [Driver authentication](01-authentication-and-sessions/driver-authentication.md) | Driver sign-up, verification, login and recovery |
| [Operator and Fleet Manager authentication](01-authentication-and-sessions/operator-and-fleet-manager-authentication.md) | Operator sign-up/login and Fleet Manager login |
| [Admin authentication and invitations](01-authentication-and-sessions/admin-authentication-and-invitations.md) | Admin login, invite, resend invite and set-password |
| [Token refresh, logout and sessions](01-authentication-and-sessions/token-refresh-logout-and-sessions.md) | Refresh rotation, logout, logout-all and session management |
| [Password recovery and change](01-authentication-and-sessions/password-recovery-and-change.md) | Forgot/reset password and change-password |
| [Auth error reference](01-authentication-and-sessions/auth-error-reference.md) | Every auth error code and what to do |

### 02 — Registration and approval

| Guide | Use |
|---|---|
| [Folder index](02-registration-and-approval/README.md) | The four registration/approval journeys and endpoint map |
| [Admin and Super Admin: reviewing registrations](02-registration-and-approval/admin-and-super-admin-reviewing-registrations.md) | Driver registration review, private documents, KYC, Operator review, account blocking |
| [Customer: authentication, profile and contact verification](02-registration-and-approval/customer-authentication-profile-and-contact-verification.md) | Customer OTP/social sign-in, profile editing, contact verification |
| [Driver app: registration from sign-up to approval](02-registration-and-approval/driver-app-registration-from-signup-to-approval.md) | Self-registration, private documents, submission, rejection and approval |
| [TVDE Operator panel: sign-up and onboarding](02-registration-and-approval/tvde-operator-panel-signup-and-onboarding.md) | Operator onboarding, documents, signing, submission and review |

### 03 — User profile and account management

| Guide | Use |
|---|---|
| [Folder index](03-user-profile-and-account-management/README.md) | Profile and account endpoints for every role |
| [Customer app: profile and account](03-user-profile-and-account-management/customer-app-profile-and-account.md) | Customer profile, avatar, contact links |
| [Driver app: profile and account](03-user-profile-and-account-management/driver-app-profile-and-account.md) | Driver profile, availability, dashboard |
| [Operator panel: profile and account](03-user-profile-and-account-management/operator-panel-profile-and-account.md) | Company read model, locked profile, account status |
| [Admin panel: user management and account status](03-user-profile-and-account-management/admin-panel-user-management-and-account-status.md) | User directory, status changes, block/unblock |
| [Shared account statuses and blocking](03-user-profile-and-account-management/shared-account-statuses-and-blocking.md) | The account lifecycle and session effects |
| [Errors and validation](03-user-profile-and-account-management/errors-and-validation.md) | Profile/status errors and field mapping |

### 04 — Driver documents and qualifications

| Guide | Use |
|---|---|
| [Folder index](04-driver-documents-and-qualifications/README.md) | Document endpoints and status model |
| [Driver app: upload and resubmission](04-driver-documents-and-qualifications/driver-app-upload-and-resubmission.md) | Upload/submit, versions, expiry, resubmission |
| [Driver app: history and downloads](04-driver-documents-and-qualifications/driver-app-document-history-and-downloads.md) | Current/latest versions, history, private links |
| [Admin panel: verification and reconciliation](04-driver-documents-and-qualifications/admin-panel-verification-and-reconciliation.md) | Pending queue, review, reject, reconcile |
| [Shared: document types, versions and expiry](04-driver-documents-and-qualifications/shared-document-types-versions-and-expiry.md) | Types, roles, statuses, expiry rules |
| [Shared: private file downloads](04-driver-documents-and-qualifications/shared-private-file-downloads.md) | Signed URLs and legacy files |
| [Legacy KYC documents and reconciliation](04-driver-documents-and-qualifications/legacy-kyc-documents-and-reconciliation.md) | Old URL-based KYC flow |
| [Errors and edge cases](04-driver-documents-and-qualifications/errors-and-edge-cases.md) | Document error handling |

### 05 — Operator, fleet and associations

| Guide | Use |
|---|---|
| [Folder index](05-operator-fleet-and-associations/README.md) | Association endpoints and object |
| [Operator panel: profile and company documents](05-operator-fleet-and-associations/tvde-operator-panel-profile-and-company-documents.md) | Company profile and documents |
| [Operator panel: IMT licence and Fleet Managers](05-operator-fleet-and-associations/tvde-operator-panel-licence-and-fleet-managers.md) | Licence dates, members, RBAC |
| [Operator panel: associations and contracts](05-operator-fleet-and-associations/tvde-operator-panel-associations-and-contracts.md) | Invite, confirm, contract, suspend, terminate |
| [Fleet Manager panel: RBAC and associations](05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md) | Permission-scoped panel |
| [Driver app: associations and contracts](05-operator-fleet-and-associations/driver-app-associations-and-contracts.md) | Accept/reject, contract, termination |
| [Admin panel: association oversight](05-operator-fleet-and-associations/admin-panel-association-oversight.md) | Global list, force-suspend, force-terminate |
| [Shared: association lifecycle and contracts](05-operator-fleet-and-associations/shared-association-lifecycle-and-contracts.md) | Status transitions and contract rules |
| [Errors and transitions](05-operator-fleet-and-associations/errors-and-transitions.md) | Domain errors and action visibility |

## 5. Status models at a glance

### Driver registration

| Status | Meaning |
|---|---|
| `DRAFT` | Editable. Personal details, address or documents are still being completed. |
| `SUBMITTED` | Handed in. The Driver cannot edit until it is cancelled, completed, or reopened by a rejection. |
| `COMPLETED` | An Admin completed the registration. KYC is still separate. |
| `CANCELLED` | Closed by the Driver. A later save reopens it as `DRAFT`. |

### KYC

| Status | Meaning |
|---|---|
| `NOT_SUBMITTED` | No document set exists yet. |
| `PENDING_DOCS` | Some documents are uploaded/submitted, but the set is not complete. |
| `UNDER_REVIEW` | The complete set is waiting for an Admin decision. |
| `APPROVED` | Identity approved; the Driver identity fields become locked. |
| `REJECTED` | Refused; the Driver must correct and resubmit. Sessions are ended. |
| `SUSPENDED` | Compliance suspension; sessions are ended and only an Admin can unblock. |

### Eligibility

`GET /api/v1/drivers/me/eligibility` returns `status`, `eligible`, `qualified`, `isAvailable`,
`reasonCodes`, `canonicalReasons`, `reasons`, `warnings`, `appliedOverrides` and `calculatedAt`.
Use `eligible` for the "Go online" button. Never derive eligibility from KYC, registration or
vehicle status yourself.

## 6. Local development accounts

`npm run seed:dev` creates these accounts on a local database. The seed prints the passwords.

| Portal | E-mail | State |
|---|---|---|
| Admin | `superadmin@deligo.test` | `SUPER_ADMIN` |
| Admin | `admin@deligo.test` | `ADMIN` |
| Operator | `operator.approved@deligo.test` | Approved Operator |
| Operator | `fleet.pending@deligo.test` | Operator under review |
| Operator | `fleet.manager@deligo.test` | Fleet Manager with full permissions |
| Operator | `fleet.limited@deligo.test` | Fleet Manager with read-only permissions |
| Driver | `driver.ready@deligo.test` | Approved, associated, vehicle assigned |
| Driver | `driver.free@deligo.test` | Approved but unassociated |
| Driver | `driver.pending@deligo.test` | KYC under review |
| Customer | `customer@deligo.test` | Seeded customer, code `123456` |

With `NODE_ENV=development`, every `@deligo.test` email and every `+35191000000X` phone number uses
the fixed code `123456`, and no real email or SMS is sent.

## 7. Where to look when something fails

1. Check the HTTP status.
2. Read `code`.
3. For `422`, map `errorSources[].path` to the form field.
4. For `401`, refresh once and retry once, unless the failing call was sign-in or refresh itself.
5. For `403`, do not refresh. The role, portal, membership, permission or account state is wrong.
6. For `409`, reload the resource and show `message`; the state changed or does not allow the action.
7. For `429`, use `Retry-After` when present. OTP cooldown and wrong-code limits do not send it.

The exact tables are in [shared-auth-and-errors.md](shared-auth-and-errors.md).
