# Implementation Guide for Frontend

This guide is for the developers building the Deligo web and mobile frontends. It describes the
current, working API in `src/modules` and is deliberately narrower than the backend's internal
documentation: it tells a client what to call, what to send, what comes back, and what to do when a
call fails.

All paths in this guide are written in full, starting with `/api/v1`. The local default is
`http://localhost:3000/api/v1`. The health check is outside the prefix: `GET /health`.

> **Source of truth:** this guide was checked against the route, validation, controller and service
> code in `src/modules/`. Where an older role guide (now in
> `docs/backend/archive/legacy-registration-guides/`) disagrees with the code, this guide follows the
> code.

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

Fleet Managers have no self-service sign-up. The Operator owner invites one
(`POST /api/v1/operator/members/invitations`) and the person accepts from the e-mail link
(`POST /api/v1/fleet-manager-invitations/accept`). They then sign in with
`POST /api/v1/auth/fleet-manager/login` and need an `ACTIVE` membership; otherwise sign-in is `403`.
A Fleet Manager of several Operators sends `X-Operator-Id` on Operator requests and reads the ids from
`GET /api/v1/fleet-manager/memberships`. See the
[Fleet Manager guide](05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md).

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
Neither makes a Driver eligible for rides. A Driver also needs verified `GROUP_2` and `CMTVDE`
certificates, an Admin-recorded criminal-record check, an Admin-verified IMT registration expiry, an
active Operator association and an approved, assigned vehicle.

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
        -> upload GROUP_2 and CMTVDE certificates; Admin verifies them and records compliance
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
        -> request IMT licence renewals (Admin approves)
        -> invite Drivers and manage associations
        -> create vehicles, submit them, Admin approves
        -> assign Drivers to vehicles
```

### Referrals (any app)

```text
share the referral code -> a friend signs up with it -> their first qualifying ride is completed
        -> the reward is paid into the wallet (GET /referrals/me, GET /wallet/me)
```

### Admin / Super Admin

```text
sign in -> invite other administrators
        -> review Driver registrations and private documents
        -> complete registrations and decide Driver KYC
        -> review Operators, record IMT licence expiry, decide renewals
        -> verify Driver criminal record and IMT registration
        -> oversee associations, vehicles, assignments and eligibility
        -> manage users, support, safety and reports
```

## 4. Read in this order

### Shared reference

| Guide | Use |
|---|---|
| [Shared authentication and errors](shared-auth-and-errors.md) | Base URL, headers, portals, cookies, tokens, envelopes, pagination, errors, private downloads, local accounts |
| [Admin panel: approvals, settings, permissions and customers](admin-panel-platform-apis.md) | Two-administrator approvals, platform settings, public config, Admin customer APIs |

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
| [Customer app: the `/customers/me` module](03-user-profile-and-account-management/customer-app-customer-module.md) | Addresses, preferences, readiness, deactivation |
| [Driver account lifecycle](03-user-profile-and-account-management/driver-account-lifecycle.md) | Driver account statuses and who can change them |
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
| [Legacy KYC documents and reconciliation](04-driver-documents-and-qualifications/legacy-kyc-documents-and-reconciliation.md) | Old URL-based KYC records and review (upload retired) |
| [Errors and edge cases](04-driver-documents-and-qualifications/errors-and-edge-cases.md) | Document error handling |

### 05 — Operator, fleet and associations

| Guide | Use |
|---|---|
| [Folder index](05-operator-fleet-and-associations/README.md) | Association endpoints and object |
| [Operator panel: profile and company documents](05-operator-fleet-and-associations/tvde-operator-panel-profile-and-company-documents.md) | Company profile and documents |
| [Operator panel: IMT licence and Fleet Managers](05-operator-fleet-and-associations/tvde-operator-panel-licence-and-fleet-managers.md) | Licence dates, members, RBAC |
| [Driver invitations](05-operator-fleet-and-associations/driver-invitations.md) | Invite a Driver by email and the accept page |
| [Operator panel: associations and contracts](05-operator-fleet-and-associations/tvde-operator-panel-associations-and-contracts.md) | Invite, confirm, contract, suspend, terminate |
| [Fleet Manager panel: RBAC and associations](05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md) | Permission-scoped panel |
| [Driver app: associations and contracts](05-operator-fleet-and-associations/driver-app-associations-and-contracts.md) | Accept/reject, contract, termination |
| [Admin panel: association oversight](05-operator-fleet-and-associations/admin-panel-association-oversight.md) | Global list, force-suspend, force-terminate |
| [Shared: association lifecycle and contracts](05-operator-fleet-and-associations/shared-association-lifecycle-and-contracts.md) | Status transitions and contract rules |
| [Errors and transitions](05-operator-fleet-and-associations/errors-and-transitions.md) | Domain errors and action visibility |

### 06 — Vehicles and vehicle documents

| Guide | Use |
|---|---|
| [Folder index](06-vehicles-and-vehicle-documents/README.md) | Vehicle endpoints and object |
| [Operator panel: vehicle management](06-vehicles-and-vehicle-documents/operator-panel.md) | Create/update, photos, documents, submit |
| [Admin panel: vehicle review](06-vehicles-and-vehicle-documents/admin-panel.md) | Approve/reject, document review, lifecycle |
| [Driver app: my vehicle](06-vehicles-and-vehicle-documents/driver-app.md) | Read-only current vehicle |
| [Shared: lifecycle and expiry](06-vehicles-and-vehicle-documents/shared-vehicle-lifecycle-and-expiry.md) | Statuses, expiry, renewal |
| [Shared: fields and documents](06-vehicles-and-vehicle-documents/shared-vehicle-fields-and-documents.md) | Field rules and categories |
| [Errors and validation](06-vehicles-and-vehicle-documents/errors-and-validation.md) | Vehicle error handling |

### 07 — Driver–vehicle assignments

| Guide | Use |
|---|---|
| [Folder index](07-driver-vehicle-assignments/README.md) | Assignment endpoints and object |
| [Operator panel: assignments](07-driver-vehicle-assignments/operator-panel.md) | Create/change/suspend/reactivate/terminate |
| [Fleet Manager panel: assignments](07-driver-vehicle-assignments/fleet-manager-panel.md) | Permission-scoped access |
| [Driver app: my assignment](07-driver-vehicle-assignments/driver-app.md) | Read current vehicle/assignment |
| [Admin panel: oversight](07-driver-vehicle-assignments/admin-panel.md) | Read-only global list/history |
| [Shared: lifecycle and conflicts](07-driver-vehicle-assignments/shared-assignment-lifecycle-and-conflicts.md) | Status, validity, conflicts |
| [Errors and troubleshooting](07-driver-vehicle-assignments/errors-and-troubleshooting.md) | Assignment errors |

### 08 — Driver eligibility management

| Guide | Use |
|---|---|
| [Folder index](08-driver-eligibility-management/README.md) | Verdict and endpoint map |
| [Driver app: eligibility](08-driver-eligibility-management/driver-app.md) | Verdict and history |
| [Operator panel: eligibility](08-driver-eligibility-management/operator-panel.md) | Associated Drivers and rechecks |
| [Admin panel: eligibility management](08-driver-eligibility-management/admin-panel.md) | Queue, audit, recheck, overrides |
| [Shared: verdict and reason catalog](08-driver-eligibility-management/shared-verdict-and-reason-catalog.md) | Every canonical reason and action |
| [Shared: overrides and audit](08-driver-eligibility-management/shared-overrides-and-audit.md) | BLOCK/EXEMPTION and audit |
| [Shared: eligibility and dispatch integration](08-driver-eligibility-management/shared-dispatch-integration.md) | Go-online gating, dispatch behaviour, restoration, mid-ride, visibility |
| [Errors and troubleshooting](08-driver-eligibility-management/errors-and-troubleshooting.md) | Eligibility errors |

### 09 — Rides and dispatch

| Guide | Use |
|---|---|
| [Folder index](09-rides-and-dispatch/README.md) | Canonical ride endpoints and statuses |
| [Customer app: booking and fares](09-rides-and-dispatch/customer-app-booking-and-fares.md) | Estimate, create (idempotent), track, cancel, share |
| [Customer app: recurring rides](09-rides-and-dispatch/customer-app-recurring-rides.md) | Recurring profiles |
| [Driver app: acceptance and trip status](09-rides-and-dispatch/driver-app-acceptance-and-trip-status.md) | Accept, arriving, arrived, start, complete, cancel |
| [Operator/Fleet: ride monitoring](09-rides-and-dispatch/operator-and-fleet-manager-ride-monitoring.md) | Scoped, PII-masked ride reads |
| [Admin panel: ride oversight](09-rides-and-dispatch/admin-panel-ride-oversight.md) | Search, history, cancel, reassign, metrics |
| [Shared: lifecycle and fares](09-rides-and-dispatch/shared-ride-lifecycle-and-fares.md) | Statuses, idempotency, fare model |
| [Errors and troubleshooting](09-rides-and-dispatch/errors-and-troubleshooting.md) | Part 13 error codes |

### 10 — Promotions, reviews and ratings

| Guide | Use |
|---|---|
| [Folder index](10-promotions-reviews-and-ratings/README.md) | Promo/review endpoints |
| [Customer app: promotions](10-promotions-reviews-and-ratings/customer-app-promotions.md) | Validate/apply promo |
| [Customer app: reviews](10-promotions-reviews-and-ratings/customer-app-reviews.md) | Review a Driver |
| [Driver app: reviews](10-promotions-reviews-and-ratings/driver-app-reviews.md) | Review a Customer |
| [Admin panel: promotions](10-promotions-reviews-and-ratings/admin-panel-promotions.md) | Create/deactivate promos |
| [Shared: promo and review rules](10-promotions-reviews-and-ratings/shared-promo-and-review-rules.md) | Formula and rating rules |

### 11 — Safety and support

| Guide | Use |
|---|---|
| [Folder index](11-safety-and-support/README.md) | SOS/support endpoints |
| [Customer app: safety and support](11-safety-and-support/customer-app-safety-and-support.md) | Contacts, SOS, tickets |
| [Driver app: safety and support](11-safety-and-support/driver-app-safety-and-support.md) | Contacts, SOS, tickets |
| [Admin panel: safety and support](11-safety-and-support/admin-panel-safety-and-support.md) | Resolve SOS, triage tickets |
| [Shared: SOS and emergency contacts](11-safety-and-support/shared-sos-and-emergency-contacts.md) | Safety rules |
| [Shared: support tickets](11-safety-and-support/shared-support-tickets.md) | Ticket model |
| [Shared: realtime events](11-safety-and-support/shared-realtime-events.md) | Socket events |

### 12 — Notifications and communications

| Guide | Use |
|---|---|
| [Folder index](12-notifications-and-communications/README.md) | Inbox and broadcast |
| [Customer and Driver inbox](12-notifications-and-communications/customer-and-driver-inbox.md) | List/read notifications |
| [Admin panel: broadcast and test SMS](12-notifications-and-communications/admin-panel-broadcast-and-test-sms.md) | Broadcast and SMS |
| [Shared: notification object](12-notifications-and-communications/shared-notification-object.md) | Fields/types |
| [Shared: push device tokens](12-notifications-and-communications/shared-push-device-tokens.md) | FCM lifecycle |
| [Shared: realtime events](12-notifications-and-communications/shared-realtime-notification-events.md) | Socket payloads |

### 13 — Analytics, finance and reporting

| Guide | Use |
|---|---|
| [Folder index](13-analytics-finance-and-reporting/README.md) | Admin-only endpoints |
| [Admin panel: dashboard and trends](13-analytics-finance-and-reporting/admin-panel-dashboard.md) | Summary and trends |
| [Admin panel: exports](13-analytics-finance-and-reporting/admin-panel-exports.md) | CSV download |
| [Admin panel: finance and pricing](13-analytics-finance-and-reporting/admin-panel-finance-and-pricing.md) | Ledger and pricing |
| [Shared: reporting formats](13-analytics-finance-and-reporting/shared-reporting-formats.md) | JSON vs CSV caveats |

### 14 — Files and uploads

| Guide | Use |
|---|---|
| [Folder index](14-files-and-uploads/README.md) | Upload endpoints/folders |
| [Customer app: avatars](14-files-and-uploads/customer-app-avatars.md) | Avatar flow |
| [Driver and Operator documents](14-files-and-uploads/driver-and-operator-documents.md) | Public and private uploads |
| [Admin panel: uploads](14-files-and-uploads/admin-panel-uploads.md) | Support/review assets |
| [Shared: upload API](14-files-and-uploads/shared-upload-api.md) | Fields and response |
| [Shared: public vs private](14-files-and-uploads/shared-public-vs-private-files.md) | Which route to use |
| [Errors and troubleshooting](14-files-and-uploads/errors-and-troubleshooting.md) | Upload errors |

### 15 — Legacy and deprecated APIs

| Guide | Use |
|---|---|
| [Folder index](15-legacy-and-deprecated-apis/README.md) | Deprecated route map |
| [Deprecated auth aliases](15-legacy-and-deprecated-apis/deprecated-auth-aliases.md) | `/auth/fleet-manager/*` |
| [Legacy fleet onboarding](15-legacy-and-deprecated-apis/legacy-fleet-onboarding.md) | `/fleet/onboarding/*` |
| [Legacy KYC document API](15-legacy-and-deprecated-apis/legacy-kyc-document-api.md) | Old `/kyc/documents` |

### 16 — Referrals and wallet

| Guide | Use |
|---|---|
| [Folder index](16-referrals-and-wallet/README.md) | Endpoint map, how the program works, statuses, money format, referral codes, errors |
| [Customer, Driver and Operator apps: referrals and wallet](16-referrals-and-wallet/user-apps-referrals-and-wallet.md) | Share screen, referral list, wallet balance and history |
| [Admin panel: referral program](16-referrals-and-wallet/admin-panel-referral-program.md) | Program settings, referral oversight, voiding, custom (vanity) codes |

### 17 - Real-Time Location Tracking (Part 15)

| Guide | Contents |
|---|---|
| [Real-Time Location Tracking](17-real-time-location-tracking/README.md) | Driver GPS submission HTTP/Socket.IO, Customer live tracking join/snapshots/reconnect/reassignment, Operator/Fleet/Admin monitoring, freshness handling, error codes |

### 18 - Fare Calculation & Pricing (Part 16)

| Guide | Contents |
|---|---|
| [Fare Calculation & Pricing](18-fare-calculation-and-pricing/README.md) | Versioned pricing configs, Maker-Checker activation, estimate/FareQuote, quote consumption, final fare breakdown, adjustments, monitoring, error codes |

### 19 - Payment Management (Part 17)

| Guide | Contents |
|---|---|
| [Payment Management](19-payment-management/README.md) | Payment creation/initiation, native Stripe PaymentSheet/SetupIntent flow with in-app 3-D Secure, publishable/test-key setup, confirm/resume, retry eligibility, saved tokenized methods, Driver/Operator/Fleet scoped summaries, Admin search/detail/history, authorized gateway refunds, reconciliation/discrepancies, statuses and error codes |

### 20 - Wallet & Transaction Management (Part 18)

| Guide | Contents |
|---|---|
| [Wallet & Transaction Management](20-wallet-and-transaction-management/README.md) | Customer wallet and balances, top-up through Part 17, wallet and split ride payment, idempotency, transaction history, Admin wallet search, maker-checker adjustments, status changes, ledger and reconciliation views, feature flags and error codes |

### 21 - Driver Earnings & Payouts (Part 19)

| Guide | Contents |
|---|---|
| [Driver Earnings & Payouts](21-driver-earnings-and-payouts/README.md) | Driver balance, earnings and period totals, payout accounts, payout requests and statuses, Operator and Fleet Manager views, Admin holds, adjustments, approvals, policies and monitoring, feature flags and error codes |

### 22 - Operator Revenue & Settlement (Part 20)

| Guide | Contents |
|---|---|
| [Operator Revenue & Settlement](22-operator-revenue-and-settlement/README.md) | Operator balances, revenue per Ride, settlement accounts, settlement requests and statuses, statement and reports, Fleet Manager views, Admin agreements, configuration, holds, adjustments and approvals, feature flags and error codes |

### 23 - Cancellation & Refunds (Part 21)

| Guide | Contents |
|---|---|
| [Cancellation & Refunds](23-cancellation-and-refunds/README.md) | Cancellation reasons, fee preview, requests that wait for approval, refund requests and states, no-shows, disputes, Operator and Fleet Manager reports, Admin review, refunds and policies, error codes |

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

Eligibility is enforced on every dispatch path (Part 10): only `ELIGIBLE` Drivers can go online or
receive requests, a refused go-online is `403 DRIVER_NOT_ELIGIBLE` with reasons in `errorSources`,
`dispatchedDriverIds` only lists Drivers who passed the final check, restoration never auto-onlines,
and losing eligibility releases a ride that has not started back to `SEARCHING` (an `IN_PROGRESS` ride
continues). See
[08 — shared dispatch integration](08-driver-eligibility-management/shared-dispatch-integration.md).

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

## 8. Final endpoint coverage audit

This guide was cross-checked against every router registered in `src/routes/index.ts` and every
`*.route.ts` / `*.legacy.ts` file.

| Audit item | Result |
|---|---:|
| Registered route entries in source | **222** |
| Canonical, non-deprecated endpoints | **210** |
| Deprecated-but-working aliases | **12** |
| Documented method + path combinations | **222** |
| Source endpoints missing from the guide | **0** |
| Guide endpoints with no source route | **0** |

The audit includes the six deprecated `/auth/fleet-manager/*` auth aliases and the six deprecated
`/fleet/onboarding/*` Operator aliases. `GET /health`, `/health/live`, `/health/ready`,
`/health/dependencies` and `GET /api/v1` are discovery endpoints outside the module router and are documented in the shared reference.

Part 10 (eligibility and dispatch integration) adds **no** route and **no** new endpoint: it is
enforcement inside the existing profile, ride and eligibility-audit routes. The audit above is
therefore unchanged. Its client behaviour is documented in
[08 — shared dispatch integration](08-driver-eligibility-management/shared-dispatch-integration.md)
and the ride guides in [09 — rides and dispatch](09-rides-and-dispatch/README.md).

The Driver eligibility routes are:

```text
GET /api/v1/drivers/me/eligibility
GET /api/v1/drivers/me/eligibility/history
```

`/api/v1/driver-eligibility/me` is not mounted and is explicitly marked as unavailable where it is
mentioned.

All relative Markdown links and heading anchors in this directory were checked and resolve to an
existing file/heading.

## 9. Final directory tree

```text
docs/frontend/
|-- README.md
|-- shared-auth-and-errors.md
|-- admin-panel-platform-apis.md
|-- 01-authentication-and-sessions/
|   |-- README.md
|   |-- admin-authentication-and-invitations.md
|   |-- auth-error-reference.md
|   |-- customer-authentication.md
|   |-- driver-authentication.md
|   |-- operator-and-fleet-manager-authentication.md
|   |-- password-recovery-and-change.md
|   `-- token-refresh-logout-and-sessions.md
|-- 02-registration-and-approval/
|   |-- README.md
|   |-- admin-and-super-admin-reviewing-registrations.md
|   |-- customer-authentication-profile-and-contact-verification.md
|   |-- driver-app-registration-from-signup-to-approval.md
|   `-- tvde-operator-panel-signup-and-onboarding.md
|-- 03-user-profile-and-account-management/
|   |-- README.md
|   |-- admin-panel-user-management-and-account-status.md
|   |-- customer-app-customer-module.md
|   |-- customer-app-profile-and-account.md
|   |-- driver-account-lifecycle.md
|   |-- driver-app-profile-and-account.md
|   |-- errors-and-validation.md
|   |-- operator-panel-profile-and-account.md
|   `-- shared-account-statuses-and-blocking.md
|-- 04-driver-documents-and-qualifications/
|   |-- README.md
|   |-- admin-panel-verification-and-reconciliation.md
|   |-- driver-app-document-history-and-downloads.md
|   |-- driver-app-upload-and-resubmission.md
|   |-- errors-and-edge-cases.md
|   |-- legacy-kyc-documents-and-reconciliation.md
|   |-- shared-document-types-versions-and-expiry.md
|   `-- shared-private-file-downloads.md
|-- 05-operator-fleet-and-associations/
|   |-- README.md
|   |-- admin-panel-association-oversight.md
|   |-- driver-app-associations-and-contracts.md
|   |-- driver-invitations.md
|   |-- errors-and-transitions.md
|   |-- fleet-manager-panel-rbac-and-associations.md
|   |-- shared-association-lifecycle-and-contracts.md
|   |-- tvde-operator-panel-associations-and-contracts.md
|   |-- tvde-operator-panel-licence-and-fleet-managers.md
|   `-- tvde-operator-panel-profile-and-company-documents.md
|-- 06-vehicles-and-vehicle-documents/
|   |-- README.md
|   |-- admin-panel.md
|   |-- driver-app.md
|   |-- errors-and-validation.md
|   |-- operator-panel.md
|   |-- shared-vehicle-fields-and-documents.md
|   `-- shared-vehicle-lifecycle-and-expiry.md
|-- 07-driver-vehicle-assignments/
|   |-- README.md
|   |-- admin-panel.md
|   |-- driver-app.md
|   |-- errors-and-troubleshooting.md
|   |-- fleet-manager-panel.md
|   |-- operator-panel.md
|   `-- shared-assignment-lifecycle-and-conflicts.md
|-- 08-driver-eligibility-management/
|   |-- README.md
|   |-- admin-panel.md
|   |-- driver-app.md
|   |-- errors-and-troubleshooting.md
|   |-- operator-panel.md
|   |-- shared-dispatch-integration.md
|   |-- shared-overrides-and-audit.md
|   `-- shared-verdict-and-reason-catalog.md
|-- 09-rides-and-dispatch/
|   |-- README.md
|   |-- admin-panel-ride-oversight.md
|   |-- customer-app-booking-and-fares.md
|   |-- customer-app-recurring-rides.md
|   |-- driver-app-acceptance-and-trip-status.md
|   |-- operator-and-fleet-manager-ride-monitoring.md
|   |-- errors-and-troubleshooting.md
|   `-- shared-ride-lifecycle-and-fares.md
|-- 10-promotions-reviews-and-ratings/
|   |-- README.md
|   |-- admin-panel-promotions.md
|   |-- customer-app-promotions.md
|   |-- customer-app-reviews.md
|   |-- driver-app-reviews.md
|   `-- shared-promo-and-review-rules.md
|-- 11-safety-and-support/
|   |-- README.md
|   |-- admin-panel-safety-and-support.md
|   |-- customer-app-safety-and-support.md
|   |-- driver-app-safety-and-support.md
|   |-- shared-realtime-events.md
|   |-- shared-sos-and-emergency-contacts.md
|   `-- shared-support-tickets.md
|-- 12-notifications-and-communications/
|   |-- README.md
|   |-- admin-panel-broadcast-and-test-sms.md
|   |-- customer-and-driver-inbox.md
|   |-- shared-notification-object.md
|   |-- shared-push-device-tokens.md
|   `-- shared-realtime-notification-events.md
|-- 13-analytics-finance-and-reporting/
|   |-- README.md
|   |-- admin-panel-dashboard.md
|   |-- admin-panel-exports.md
|   |-- admin-panel-finance-and-pricing.md
|   `-- shared-reporting-formats.md
|-- 14-files-and-uploads/
|   |-- README.md
|   |-- admin-panel-uploads.md
|   |-- customer-app-avatars.md
|   |-- driver-and-operator-documents.md
|   |-- errors-and-troubleshooting.md
|   |-- shared-public-vs-private-files.md
|   `-- shared-upload-api.md
|-- 15-legacy-and-deprecated-apis/
|   |-- README.md
|   |-- deprecated-auth-aliases.md
|   |-- legacy-fleet-onboarding.md
|   `-- legacy-kyc-document-api.md
|-- 16-referrals-and-wallet/
|   |-- README.md
|   |-- admin-panel-referral-program.md
|   `-- user-apps-referrals-and-wallet.md
|-- 17-real-time-location-tracking/
|   `-- README.md
|-- 18-fare-calculation-and-pricing/
|   `-- README.md
|-- 19-payment-management/
|   `-- README.md
|-- 20-wallet-and-transaction-management/
|   `-- README.md
|-- 21-driver-earnings-and-payouts/
|   `-- README.md
|-- 22-operator-revenue-and-settlement/
|   `-- README.md
`-- 23-cancellation-and-refunds/
    `-- README.md
```

## 10. Quick-start checklist for frontend developers

### Environment and first call

- [ ] Set the API base to `http://localhost:3000/api/v1` locally.
- [ ] Check `GET /health` before opening the app.
- [ ] Confirm the browser origin is in the backend `CORS_ORIGIN`.
- [ ] Run `npm run seed:dev` for local accounts.
- [ ] Use `NODE_ENV=development` only on a local, non-public server.

### Auth and sessions

- [ ] Send `Content-Type: application/json` for JSON bodies.
- [ ] Send `X-Auth-Portal` on `/auth/login`, `/auth/forgot-password` and `/auth/reset-password`.
- [ ] Use the right portal: `customer`, `driver`, `operator`, `admin`.
- [ ] Keep the access token in memory; keep the refresh token in the portal cookie or secure storage.
- [ ] Web: send `credentials: 'include'` on auth calls.
- [ ] Native: send `X-Client-Platform: mobile` and store `data.tokens.refreshToken`.
- [ ] Run one refresh at a time; share the in-flight promise across requests and tabs.
- [ ] Refresh once on `401`, retry once, then sign out.
- [ ] Never refresh on `403`; show the role/status/membership message.
- [ ] On logout, send the newest refresh token and clear local tokens.

### Request/response handling

- [ ] Branch on HTTP status and `code`, not `message`.
- [ ] Map `422 errorSources[].path` to fields.
- [ ] Handle `meta` vs `data.pagination` per endpoint.
- [ ] Treat ids as opaque strings.
- [ ] Send ISO UTC dates with `Z`.
- [ ] Do not send `null`/empty values to partial-update routes unless the schema allows it.

### Onboarding and operations

- [ ] Customer: `request-otp` -> `verify-otp` -> profile.
- [ ] Driver: sign-up -> verify -> registration -> 5 private documents -> submit -> Admin review.
- [ ] Operator: sign-up -> verify -> onboarding -> documents -> submit -> Admin review.
- [ ] Driver must have an active association and an approved assigned vehicle before eligibility.
- [ ] Use `GET /api/v1/drivers/me/eligibility` as the only Go-Online decision.
- [ ] Never derive eligibility from KYC, registration, association or vehicle status alone.
- [ ] Admin: `ADMIN` and `SUPER_ADMIN`; only Super Admin manages other admins.

### Files

- [ ] `POST /upload` requires a bearer token.
- [ ] Use the returned `url`, not `key`, in domain payloads.
- [ ] Driver identity documents use `/driver-documents/uploads` (private).
- [ ] Private download links last 120 seconds and must not include `Authorization`.
- [ ] `private-document:<fileId>` is a marker, not a URL.

### Realtime

- [ ] Authenticate Socket.IO with the access token.
- [ ] `join_ride` before chat/location.
- [ ] Reconcile socket events with a REST fetch after reconnect.
- [ ] Use REST `body` vs socket `message` correctly for notifications.

### Before release

- [ ] Confirm every role has the correct portal header and cookie name.
- [ ] Confirm no refresh retry loop.
- [ ] Confirm private file URLs are never logged or cached.
- [ ] Confirm 401/403/409/422/429 screens exist.
- [ ] Confirm the final endpoint list matches the backend branch you deploy.
