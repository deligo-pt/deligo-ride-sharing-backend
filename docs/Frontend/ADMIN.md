# Admin Panel Guide

## Navigation

- Capabilities and Modules
- Status Transitions
- Permission Boundaries
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflows
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Getting Started, Authentication and Roles, User and Profile, Driver and KYC, Operator Onboarding, Vehicle Management, Ride Management, Promotions and Coupons, Fare and Pricing, Support, Safety and SOS, Notifications, Analytics, Finance and Ledger, Common Workflows, Known Backend Behaviours.

This guide shows what the Admin panel can do and which module page documents each feature. It does not repeat the API reference.

## Capabilities and Modules

| Feature | What the Admin can do | Module page |
|---|---|---|
| Users | List users, suspend, deactivate or reactivate an account, invite another Admin | User and Profile |
| Driver and Operator review | Review queue, approve, reject, block, unblock, review documents | Driver and KYC, Operator Onboarding |
| Vehicles | List vehicles, verify documents, approve/reject, suspend, deactivate, reinstate, reactivate | Vehicle Management |
| Rides | List all rides, read a ride, cancel any ride, run the recurring-rides scheduler | Ride Management, Recurring Rides |
| Pricing | List and update pricing rules | Fare and Pricing |
| Promotions | Create, list, activate and deactivate promo codes | Promotions and Coupons |
| Support | Read all tickets, update ticket status and priority | Support |
| Safety | Active SOS alerts (live and by API), resolve alerts | Safety and SOS, Real-time Communication (Socket.IO) |
| Notifications | Broadcast, send a test SMS | Notifications |
| Analytics and finance | Dashboard, trends, CSV export, ledger summary | Analytics, Finance and Ledger |

## Status Transitions

| What | Transition | Admin action |
|---|---|---|
| Driver or Operator account | `PENDING_VERIFICATION` -> `ACTIVE` or stays pending with a rejection | Approve or reject |
| Account block | any -> `SUSPENDED` -> previous status | Block, unblock |
| Any account | `ACTIVE` to `SUSPENDED` or `DEACTIVATED`, and back | Change a user's status |
| Vehicle approval | `PENDING_REVIEW` -> `APPROVED`/`REJECTED`; lifecycle actions for `SUSPENDED`, `DEACTIVATED`, `EXPIRED` | Review a vehicle, verify documents, manage lifecycle |
| Ride | any unfinished status -> `CANCELLED` | Cancel any ride |
| SOS alert | `ACTIVE` -> `RESOLVED` or `FALSE_ALARM` | Resolve an alert |
| Support ticket | `OPEN` -> `IN_PROGRESS` -> `RESOLVED` | Update a ticket |
| Promo code | active to inactive, and back | Activate or deactivate |

## Permission Boundaries

An Admin has the Admin routes but not the Super Admin only actions. These two answer `403 FORBIDDEN` for an Admin:

| Action | Rule |
|---|---|
| Invite a Super Admin (`POST /auth/admin/create` with `role: SUPER_ADMIN`) | Only a Super Admin can. |
| Change an administrator's status (`PATCH /users/:userId/status` on an Admin or Super Admin) | Only a Super Admin can. |

An Admin also cannot change the own status.

## A. Overview

- **Purpose:** the back office: review Drivers and Operators (KYC / onboarding), review vehicles, manage users, promotions, pricing, support, safety and notifications, and read analytics.
- **Role:** `ADMIN` (and `SUPER_ADMIN`, who satisfies every Admin route).
- **Authentication:** Bearer access token + `X-Auth-Portal: admin`.

## B. Authentication flow

| Step | API |
|---|---|
| Receive invitation | An existing Admin calls `POST /auth/admin/create`; the e-mail contains a one-time token (valid 24 h). |
| Set password | `POST /auth/admin/set-password` with `{ token, password }`. |
| Lost invitation | `POST /auth/admin/resend-invite` (always `200`, same message for every address). |
| Sign in | `POST /auth/login` + `X-Auth-Portal: admin` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: admin` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_admin`. Admins are never self-registered.
- Admin and Super Admin both sign in through the `admin` portal; read `data.user.role` to know which one.

**Invitation e-mail failures** (`POST /auth/admin/create`, backend behaviour):

| Situation | Result |
|---|---|
| The mail provider reports a failure, in Development | The failure is logged and the request still returns `201`. |
| The mail provider reports a failure, in Production | `500` with `code: EMAIL_DELIVERY_FAILED`. The invitation token is deleted. |
| The e-mail code throws an unexpected exception | `500` with `code: EMAIL_DELIVERY_FAILED` in Development and in Production. The invitation token is deleted. |
| Retrying `POST /auth/admin/create` for the same e-mail after a `500` | May return `409 CONFLICT`. The Admin user record is created **before** the e-mail is sent and is not rolled back. Use `POST /auth/admin/resend-invite` instead. |

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| Invite an administrator | POST | `/api/v1/auth/admin/create` | User and Profile |
| Resend an administrator invitation | POST | `/api/v1/auth/admin/resend-invite` | User and Profile |
| Accept invitation - set password | POST | `/api/v1/auth/admin/set-password` | User and Profile |
| List users | GET | `/api/v1/users` | User and Profile |
| Change a user's status | PATCH | `/api/v1/users/:userId/status` | User and Profile |
| Pending reviews (Drivers and Operators) | GET | `/api/v1/kyc/pending` | Driver and KYC |
| Approve a Driver / Operator | PATCH | `/api/v1/kyc/:id/accept-user` | Driver and KYC |
| Unblock a Driver / Operator | PATCH | `/api/v1/kyc/:id/unblock-user` | Driver and KYC |
| Block a Driver / Operator | PATCH | `/api/v1/kyc/:id/block-user` | Driver and KYC |
| Reject a Driver / Operator | PATCH | `/api/v1/kyc/:id/reject-user` | Driver and KYC |
| Driver document sets awaiting review | GET | `/api/v1/kyc/documents/pending` | Driver and KYC |
| All driver document sets | GET | `/api/v1/kyc/documents/all` | Driver and KYC |
| Review a driver document set | PATCH | `/api/v1/kyc/documents/:id/review` | Driver and KYC |
| Driver profiles awaiting KYC decision | GET | `/api/v1/kyc/profiles/pending` | Driver and KYC |
| Decide a driver's KYC | PATCH | `/api/v1/kyc/profiles/:driverProfileId/review` | Driver and KYC |
| List vehicles | GET | `/api/v1/vehicles` | Vehicle Management |
| Get vehicle detail | GET | `/api/v1/vehicles/:id` | Vehicle Management |
| Approve / reject a vehicle | PATCH | `/api/v1/vehicles/:id/review` | Vehicle Management |
| Verify / reject a document | PATCH | `/api/v1/vehicles/:id/documents/:documentId/review` | Vehicle Management |
| Suspend / deactivate a vehicle | PATCH | `/api/v1/vehicles/:id/suspend`, `/deactivate` | Vehicle Management |
| Reinstate / reactivate a vehicle | PATCH | `/api/v1/vehicles/:id/reinstate`, `/reactivate` | Vehicle Management |
| Cancel any ride | PATCH | `/api/v1/rides/:id/admin-cancel` | Ride Management |
| Run the recurring-rides scheduler now | POST | `/api/v1/rides/recurring/evaluate` | Recurring Rides |
| Create a promo code | POST | `/api/v1/promotions` | Promotions and Coupons |
| List promo codes | GET | `/api/v1/promotions` | Promotions and Coupons |
| Activate / deactivate a promo code | PATCH | `/api/v1/promotions/:id` | Promotions and Coupons |
| Update a support ticket | PATCH | `/api/v1/support/admin/tickets/:id` | Support |
| Active SOS alerts | GET | `/api/v1/safety/sos/active` | Safety and SOS |
| Resolve an SOS alert | PATCH | `/api/v1/safety/sos/:id/resolve` | Safety and SOS |
| Broadcast a notification | POST | `/api/v1/notifications/broadcast` | Notifications |
| Send a test SMS | POST | `/api/v1/notifications/test-sms` | Notifications |
| Dashboard summary | GET | `/api/v1/analytics/dashboard` | Analytics |
| Trends over time | GET | `/api/v1/analytics/trends` | Analytics |
| Export a CSV report | GET | `/api/v1/analytics/export` | Analytics |
| Financial ledger summary | GET | `/api/v1/finances/ledger` | Finance and Ledger |
| List pricing rules | GET | `/api/v1/pricing` | Fare and Pricing |
| Update a pricing rule | PATCH | `/api/v1/pricing/:vehicleType` | Fare and Pricing |
| Get my profile | GET | `/api/v1/profile/me` | User and Profile |
| Save my push (FCM) token | PATCH | `/api/v1/users/fcm-token` | Notifications |
| List rides | GET | `/api/v1/rides` | Ride Management |
| Get one ride | GET | `/api/v1/rides/:id` | Ride Management |
| Reviews about me | GET | `/api/v1/reviews/me` | Reviews and Ratings |
| Add an emergency contact | POST | `/api/v1/support/emergency-contacts` | Safety and SOS |
| List my emergency contacts | GET | `/api/v1/support/emergency-contacts` | Safety and SOS |
| Create a support ticket | POST | `/api/v1/support/tickets` | Support |
| List support tickets | GET | `/api/v1/support/tickets` | Support |
| Add a message to a ticket | POST | `/api/v1/support/tickets/:id/messages` | Support |
| List my notifications | GET | `/api/v1/notifications` | Notifications |
| Mark all notifications as read | PATCH | `/api/v1/notifications/read-all` | Notifications |
| Mark one notification as read | PATCH | `/api/v1/notifications/:id/read` | Notifications |
| Upload a single file | POST | `/api/v1/upload` | File Upload |
| Upload several files | POST | `/api/v1/upload/multiple` | File Upload |
| Login - Driver / Operator / Fleet Manager / Admin | POST | `/api/v1/auth/login` | Authentication and Roles |
| Forgot password - request reset code | POST | `/api/v1/auth/forgot-password` | Authentication and Roles |
| Reset password - set a new password with the code | POST | `/api/v1/auth/reset-password` | Authentication and Roles |
| Refresh access token (cookie) | POST | `/api/v1/auth/refresh` | Authentication and Roles |
| Logout (current session) | POST | `/api/v1/auth/logout` | Authentication and Roles |
| Logout from all devices | POST | `/api/v1/auth/logout-all` | Authentication and Roles |
| List my active sessions | GET | `/api/v1/auth/sessions` | Authentication and Roles |
| Revoke one of my sessions | DELETE | `/api/v1/auth/sessions/:sessionId` | Authentication and Roles |
| Change password | POST | `/api/v1/auth/change-password` | Authentication and Roles |

## D. Frontend integration workflows

**Approving a new Driver.** `GET /kyc/pending?role=DRIVER` (queue, paginated by `meta`) -> open the driver's documents with `GET /kyc/documents/pending` -> `PATCH /kyc/:id/accept-user` (activate) or `PATCH /kyc/:id/reject-user` with a reason. Document-level and profile-level decisions also exist (`/kyc/documents/:id/review`, `/kyc/profiles/:driverProfileId/review`). **Which id goes where:** `/kyc/:id/*-user` takes the **user** id (`items[].id` of `/kyc/pending`); `/kyc/documents/:id/review` takes the **document set** id; `/kyc/profiles/:driverProfileId/review` takes the **driver profile** id.

**Approving an Operator.** The same queue with `role=TVDE_OPERATOR`, then `accept-user` / `reject-user`.

**Vehicles.** `GET /vehicles?status=PENDING_REVIEW` -> document review -> `PATCH /vehicles/:id/review`. Reject requires `reason`; every current mandatory document must be `VERIFIED` before approval. Use `/documents/:documentId/review` to set `UNDER_REVIEW`, `VERIFIED`, `REJECTED` or `RESUBMISSION_REQUIRED`. Suspend, deactivate, reinstate and reactivate have separate endpoints.

**Users.** `GET /users?role=&status=&page=&limit=` -> `PATCH /users/:userId/status`. Suspending ends the user's access immediately (their next call returns `401`) and takes a driver offline. Only a suspended/deactivated account can be set back to `ACTIVE` here.

**Promotions.** Create (`POST /promotions`), list, then switch on/off (`PATCH /promotions/:id`); codes cannot be edited after creation.

**Support and safety.** List all tickets with `GET /support/tickets`, reply with `POST /support/tickets/:id/messages`, set status/priority with `PATCH /support/admin/tickets/:id`. A reply by an admin to a ticket that has no admin yet makes that admin the ticket's admin (`adminId` is set), and any message on an `OPEN` ticket moves it to `IN_PROGRESS`; `PATCH /support/admin/tickets/:id` also sets you as the admin when the ticket has none. SOS: `GET /safety/sos/active`, then `PATCH /safety/sos/:id/resolve` (`RESOLVED` or `FALSE_ALARM`). Live alerts also arrive on Socket.IO.

**Analytics.** `GET /analytics/dashboard`, `/analytics/trends`, `/finances/ledger`; `GET /analytics/export` returns a **CSV file**, not JSON (download it as a blob).

**Pricing.** `GET /pricing`, then `PATCH /pricing/:vehicleType` (affects every new estimate immediately).

## E. Permission restrictions

- Admin routes require `ADMIN` or `SUPER_ADMIN`; every other role gets `403`.
- **Admin vs Super Admin** (the only differences found in the code):
  1. Only a Super Admin can invite another **Super Admin** (`POST /auth/admin/create` with `role: SUPER_ADMIN`).
  2. Only a Super Admin can change the status of **another administrator** (`PATCH /users/:userId/status`); an Admin gets `403`.
  3. The last active Super Admin can never be suspended or deactivated, and nobody can change their own status.
- `GET /users` without a `role` filter lists **every role**, including Operators, Fleet Managers and administrators (with each user's `fcmToken`). The `role` filter itself accepts only `CUSTOMER` and `DRIVER`, so administrators and Operators can be found only in the unfiltered list.
- The `accessLabel` of an admin profile (`SUPPORT` / `REGIONAL`) exists in the data but **no route enforces it**: every Admin can call every Admin API.
- Both Super-Admin-only actions are listed under Permission Boundaries above.
- Approving an account is a KYC/onboarding decision; the status endpoint cannot approve a pending account.

## F. Frontend developer notes

- **Headers:** `Authorization`; `X-Auth-Portal: admin` on password routes.
- **Pagination:** `meta` for users, rides, promotions, tickets, KYC queue and vehicles. The vehicle collection keeps `data` as an array and adds `meta`.
- **Dates** in filters are ISO 8601 (`2026-12-01T00:00:00Z`).
- **Destructive/notifying actions:** broadcast, test SMS, status changes and pricing changes affect real users: add a confirmation dialog.
- **Common mistakes:** passing a user id where a document-set id is expected; using `/users` to find Operators; expecting JSON from `/analytics/export`; expecting a `SUPPORT`-label admin to be restricted.
