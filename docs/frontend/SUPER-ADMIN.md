# Super Admin Panel

Postman folder: **07 - Super Admin Panel** (sign-in: *01 - Shared Authentication > Password sign-in*, `portal=admin`).

## A. Overview

- **Purpose:** the highest back-office role. A Super Admin can do **everything an Admin can** ([ADMIN.md](ADMIN.md)) plus manage the administrators themselves.
- **Role:** `SUPER_ADMIN`. Routes that allow `ADMIN` also allow `SUPER_ADMIN`.
- **Authentication:** identical to the Admin panel: `X-Auth-Portal: admin`, cookie `rt_admin`, Bearer access token.

## B. Authentication flow

Same as [ADMIN.md](ADMIN.md#b-authentication-flow). The first Super Admin is created by the deployment's seed, never through the API. Further Super Admins are invited by an existing Super Admin.

## C. API reference

The Super-Admin-specific capabilities are two **permission-boundary** uses of endpoints that Admins also have:

### Invite a Super Admin

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/auth/admin/create` |
| **Authentication** | Bearer access token |
| **Permission** | `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 07 - Super Admin Panel › Super Admin only › Invite a Super Admin |

Same endpoint as *Invite an administrator* with `role: SUPER_ADMIN`. A SUPER_ADMIN receives `201`; an ADMIN receives `403 FORBIDDEN` ("Only a SUPER_ADMIN can create another SUPER_ADMIN"). Use an unused `inviteEmail`.

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "firstName": "Rui",
  "lastName": "Almeida",
  "email": "new.admin@example.com",
  "role": "SUPER_ADMIN"
}
```

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Admin invitation sent successfully",
  "data": {
    "user": {
      "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
      "role": "SUPER_ADMIN",
      "status": "PENDING_VERIFICATION"
    },
    "message": "Admin created. Invitation link sent to email."
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The caller is an ADMIN, not a SUPER_ADMIN. |
| 409 | `CONFLICT` | E-mail already in use. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Change an administrator's status

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/:userId/status` |
| **Authentication** | Bearer access token |
| **Permission** | `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>`<br>`Content-Type: application/json` |
| **Query parameters** | None |
| **Postman** | 07 - Super Admin Panel › Super Admin only › Change an administrator's status |

Same endpoint as *Change a user's status*, aimed at an **administrator** (`adminUserId`, saved when you invite one). An ADMIN caller gets `403 FORBIDDEN`. The last active SUPER_ADMIN cannot be suspended or deactivated.

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Request body**

```json
{
  "status": "SUSPENDED",
  "reason": "Left the company"
}
```

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User status updated successfully",
  "data": {
    "id": "b6c7d8e9-f0a1-4b2c-9d4e-5f60718293a4",
    "email": "new.admin@example.com",
    "role": "ADMIN",
    "status": "SUSPENDED"
  }
}
```

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | Caller is not a SUPER_ADMIN; own account; last active SUPER_ADMIN. |
| 404 | `NOT_FOUND` | No such user. |
| 400 | `BAD_REQUEST` | Already in that status. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Every Admin API is also available

The complete list, with request/response details, is in [ADMIN.md](ADMIN.md):

| API | Method | Endpoint | Details |
|---|---|---|---|
| Invite an administrator | `POST` | `/api/v1/auth/admin/create` | [ADMIN](ADMIN.md#invite-an-administrator) |
| Resend an administrator invitation | `POST` | `/api/v1/auth/admin/resend-invite` | [ADMIN](ADMIN.md#resend-an-administrator-invitation) |
| Accept invitation - set password | `POST` | `/api/v1/auth/admin/set-password` | [ADMIN](ADMIN.md#accept-invitation---set-password) |
| List users | `GET` | `/api/v1/users` | [ADMIN](ADMIN.md#list-users) |
| Change a user's status | `PATCH` | `/api/v1/users/:userId/status` | [ADMIN](ADMIN.md#change-a-users-status) |
| Pending reviews (Drivers and Operators) | `GET` | `/api/v1/kyc/pending` | [ADMIN](ADMIN.md#pending-reviews-drivers-and-operators) |
| Approve a Driver / Operator | `PATCH` | `/api/v1/kyc/:id/accept-user` | [ADMIN](ADMIN.md#approve-a-driver--operator) |
| Unblock a Driver / Operator | `PATCH` | `/api/v1/kyc/:id/unblock-user` | [ADMIN](ADMIN.md#unblock-a-driver--operator) |
| Block a Driver / Operator | `PATCH` | `/api/v1/kyc/:id/block-user` | [ADMIN](ADMIN.md#block-a-driver--operator) |
| Reject a Driver / Operator | `PATCH` | `/api/v1/kyc/:id/reject-user` | [ADMIN](ADMIN.md#reject-a-driver--operator) |
| Driver document sets awaiting review | `GET` | `/api/v1/kyc/documents/pending` | [ADMIN](ADMIN.md#driver-document-sets-awaiting-review) |
| All driver document sets | `GET` | `/api/v1/kyc/documents/all` | [ADMIN](ADMIN.md#all-driver-document-sets) |
| Review a driver document set | `PATCH` | `/api/v1/kyc/documents/:id/review` | [ADMIN](ADMIN.md#review-a-driver-document-set) |
| Driver profiles awaiting KYC decision | `GET` | `/api/v1/kyc/profiles/pending` | [ADMIN](ADMIN.md#driver-profiles-awaiting-kyc-decision) |
| Decide a driver's KYC | `PATCH` | `/api/v1/kyc/profiles/:driverProfileId/review` | [ADMIN](ADMIN.md#decide-a-drivers-kyc) |
| List vehicles | `GET` | `/api/v1/vehicles` | [ADMIN](ADMIN.md#list-vehicles) |
| Approve / reject / suspend a vehicle | `PATCH` | `/api/v1/vehicles/:id/review` | [ADMIN](ADMIN.md#approve--reject--suspend-a-vehicle) |
| Cancel any ride | `PATCH` | `/api/v1/rides/:id/admin-cancel` | [ADMIN](ADMIN.md#cancel-any-ride) |
| Run the recurring-rides scheduler now | `POST` | `/api/v1/rides/recurring/evaluate` | [ADMIN](ADMIN.md#run-the-recurring-rides-scheduler-now) |
| Create a promo code | `POST` | `/api/v1/promotions` | [ADMIN](ADMIN.md#create-a-promo-code) |
| List promo codes | `GET` | `/api/v1/promotions` | [ADMIN](ADMIN.md#list-promo-codes) |
| Activate / deactivate a promo code | `PATCH` | `/api/v1/promotions/:id` | [ADMIN](ADMIN.md#activate--deactivate-a-promo-code) |
| Update a support ticket | `PATCH` | `/api/v1/support/admin/tickets/:id` | [ADMIN](ADMIN.md#update-a-support-ticket) |
| Active SOS alerts | `GET` | `/api/v1/safety/sos/active` | [ADMIN](ADMIN.md#active-sos-alerts) |
| Resolve an SOS alert | `PATCH` | `/api/v1/safety/sos/:id/resolve` | [ADMIN](ADMIN.md#resolve-an-sos-alert) |
| Broadcast a notification | `POST` | `/api/v1/notifications/broadcast` | [ADMIN](ADMIN.md#broadcast-a-notification) |
| Send a test SMS | `POST` | `/api/v1/notifications/test-sms` | [ADMIN](ADMIN.md#send-a-test-sms) |
| Dashboard summary | `GET` | `/api/v1/analytics/dashboard` | [ADMIN](ADMIN.md#dashboard-summary) |
| Trends over time | `GET` | `/api/v1/analytics/trends` | [ADMIN](ADMIN.md#trends-over-time) |
| Export a CSV report | `GET` | `/api/v1/analytics/export` | [ADMIN](ADMIN.md#export-a-csv-report) |
| Financial ledger summary | `GET` | `/api/v1/finances/ledger` | [ADMIN](ADMIN.md#financial-ledger-summary) |
| List pricing rules | `GET` | `/api/v1/pricing` | [ADMIN](ADMIN.md#list-pricing-rules) |
| Update a pricing rule | `PATCH` | `/api/v1/pricing/:vehicleType` | [ADMIN](ADMIN.md#update-a-pricing-rule) |

### Shared APIs a Super Admin can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
| List rides | `GET` | `/api/v1/rides` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-rides) |
| Get one ride | `GET` | `/api/v1/rides/:id` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-one-ride) |
| Reviews about me | `GET` | `/api/v1/reviews/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#reviews-about-me) |
| Add an emergency contact | `POST` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-an-emergency-contact) |
| List my emergency contacts | `GET` | `/api/v1/support/emergency-contacts` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-emergency-contacts) |
| Create a support ticket | `POST` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#create-a-support-ticket) |
| List support tickets | `GET` | `/api/v1/support/tickets` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-support-tickets) |
| Add a message to a ticket | `POST` | `/api/v1/support/tickets/:id/messages` | [SHARED-RESOURCES](SHARED-RESOURCES.md#add-a-message-to-a-ticket) |
| List my notifications | `GET` | `/api/v1/notifications` | [SHARED-RESOURCES](SHARED-RESOURCES.md#list-my-notifications) |
| Mark all notifications as read | `PATCH` | `/api/v1/notifications/read-all` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-all-notifications-as-read) |
| Mark one notification as read | `PATCH` | `/api/v1/notifications/:id/read` | [SHARED-RESOURCES](SHARED-RESOURCES.md#mark-one-notification-as-read) |
| Upload a single file | `POST` | `/api/v1/upload` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-a-single-file) |
| Upload several files | `POST` | `/api/v1/upload/multiple` | [SHARED-RESOURCES](SHARED-RESOURCES.md#upload-several-files) |
| Login - Driver / Operator / Fleet Manager / Admin | `POST` | `/api/v1/auth/login` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#login---driver--operator--fleet-manager--admin) |
| Forgot password - request reset code | `POST` | `/api/v1/auth/forgot-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#forgot-password---request-reset-code) |
| Reset password - set a new password with the code | `POST` | `/api/v1/auth/reset-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#reset-password---set-a-new-password-with-the-code) |
| Refresh access token (cookie) | `POST` | `/api/v1/auth/refresh` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#refresh-access-token-cookie) |
| Logout (current session) | `POST` | `/api/v1/auth/logout` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-current-session) |
| Logout from all devices | `POST` | `/api/v1/auth/logout-all` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#logout-from-all-devices) |
| List my active sessions | `GET` | `/api/v1/auth/sessions` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#list-my-active-sessions) |
| Revoke one of my sessions | `DELETE` | `/api/v1/auth/sessions/:sessionId` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#revoke-one-of-my-sessions) |
| Change password | `POST` | `/api/v1/auth/change-password` | [SHARED-AUTHENTICATION](SHARED-AUTHENTICATION.md#change-password) |

## D. Frontend integration workflows

- **Appoint a Super Admin:** show the `SUPER_ADMIN` option in the invite form **only** when `user.role === "SUPER_ADMIN"`; the server refuses it for Admins (`403`).
- **Suspend or reactivate an administrator:** get the administrator's id from `GET /users` **without** a `role` filter and filter the result by `role` on the client (`ADMIN`, `SUPER_ADMIN`); the `role` filter cannot select administrators and the list is paginated. Then call `PATCH /users/:userId/status`.
- **Last Super Admin guard:** surface the `403` "This is the last active SUPER_ADMIN..." message; appoint a second Super Admin first.
- Everything else: follow [ADMIN.md](ADMIN.md).

## E. Permission restrictions

| Capability | Admin | Super Admin |
|---|---|---|
| All Admin APIs (KYC review, vehicles, users, promotions, pricing, analytics, support, safety, notifications) | yes | yes |
| Invite an `ADMIN` | yes | yes |
| Invite a `SUPER_ADMIN` | no (`403`) | yes |
| Change another administrator's status | no (`403`) | yes |
| Change **own** status | no | no |
| Suspend / deactivate the last active Super Admin | n/a | no (`403`) |

The two rows where an Admin gets `403` (inviting a Super Admin, changing another administrator's status) have Postman checks to run as an ADMIN: *06 - Admin Panel › Permission boundaries (run as ADMIN)* (see [ADMIN.md](ADMIN.md#permission-boundaries-what-an-admin-may-not-do)).

## F. Frontend developer notes

- The role comes from the sign-in response / `GET /profile/me`, not from the token payload.
- A Super Admin token works on every Admin route, so one back-office app can serve both roles and just hide the Super-Admin-only actions for Admins.
- **Common mistakes:** assuming Super Admin needs a different portal header (it does not); sending `role=ADMIN` or `role=SUPER_ADMIN` to `GET /users` (`422`: the filter accepts only `CUSTOMER` and `DRIVER`; omit it and filter on the client); forgetting that the unfiltered list is paginated.
