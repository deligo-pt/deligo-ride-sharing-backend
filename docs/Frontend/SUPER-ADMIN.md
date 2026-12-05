# Super Admin Panel Guide

## Navigation

- Capabilities and Modules
- Super Admin Only Actions
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflows
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Admin Panel Guide, Getting Started, Authentication and Roles, User and Profile, Common Workflows, Known Backend Behaviours.

A Super Admin can call every Admin API and in addition manages the administrators themselves. This guide lists only what is specific to the Super Admin. For the other features see the Admin Panel Guide.

## Capabilities and Modules

| Feature | What the Super Admin can do | Module page |
|---|---|---|
| Everything an Admin can do | All Admin APIs | Admin Panel Guide |
| Invite a Super Admin | `POST /auth/admin/create` with `role: SUPER_ADMIN` | User and Profile |
| Change an administrator's status | `PATCH /users/:userId/status` on an Admin or Super Admin | User and Profile |

## Super Admin Only Actions

| Action | Rule |
|---|---|
| Invite a Super Admin | An Admin gets `403 FORBIDDEN`. |
| Change an administrator's status | An Admin gets `403 FORBIDDEN`. The last active Super Admin cannot be suspended or deactivated (`403`). A Super Admin cannot change the own status. |
| The first Super Admin | Created by the deployment's seed, never through the API. |

## A. Overview

- **Purpose:** the highest back-office role. A Super Admin can do **everything an Admin can** (Admin Panel Guide) plus manage the administrators themselves.
- **Role:** `SUPER_ADMIN`. Routes that allow `ADMIN` also allow `SUPER_ADMIN`.
- **Authentication:** identical to the Admin panel: `X-Auth-Portal: admin`, cookie `rt_admin`, Bearer access token.

## B. Authentication flow

Same as B. Authentication flow (see Admin Panel Guide). The first Super Admin is created by the deployment's seed, never through the API. Further Super Admins are invited by an existing Super Admin.

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| Invite a Super Admin | POST | `/api/v1/auth/admin/create` | User and Profile |
| Change an administrator's status | PATCH | `/api/v1/users/:userId/status` | User and Profile |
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
| Approve / reject / suspend a vehicle | PATCH | `/api/v1/vehicles/:id/review` | Vehicle Management |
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

- **Appoint a Super Admin:** show the `SUPER_ADMIN` option in the invite form **only** when `user.role === "SUPER_ADMIN"`; the server refuses it for Admins (`403`).
- **Suspend or reactivate an administrator:** get the administrator's id from `GET /users` **without** a `role` filter and filter the result by `role` on the client (`ADMIN`, `SUPER_ADMIN`); the `role` filter cannot select administrators and the list is paginated. Then call `PATCH /users/:userId/status`.
- **Last Super Admin guard:** surface the `403` "This is the last active SUPER_ADMIN..." message; appoint a second Super Admin first.
- Everything else: follow Admin Panel Guide.

## E. Permission restrictions

| Capability | Admin | Super Admin |
|---|---|---|
| All Admin APIs (KYC review, vehicles, users, promotions, pricing, analytics, support, safety, notifications) | yes | yes |
| Invite an `ADMIN` | yes | yes |
| Invite a `SUPER_ADMIN` | no (`403`) | yes |
| Change another administrator's status | no (`403`) | yes |
| Change **own** status | no | no |
| Suspend / deactivate the last active Super Admin | n/a | no (`403`) |

The two rows where an Admin gets `403` (inviting a Super Admin, changing another administrator's status) are also listed under Permission Boundaries in the Admin Panel Guide.

## F. Frontend developer notes

- The role comes from the sign-in response / `GET /profile/me`, not from the token payload.
- A Super Admin token works on every Admin route, so one back-office app can serve both roles and just hide the Super-Admin-only actions for Admins.
- **Common mistakes:** assuming Super Admin needs a different portal header (it does not); sending `role=ADMIN` or `role=SUPER_ADMIN` to `GET /users` (`422`: the filter accepts only `CUSTOMER` and `DRIVER`; omit it and filter on the client); forgetting that the unfiltered list is paginated.
