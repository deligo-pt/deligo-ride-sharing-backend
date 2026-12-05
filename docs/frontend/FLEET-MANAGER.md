# Fleet Manager Panel

Postman folder: **05 - Fleet Manager Panel** (sign-in: *01 - Shared Authentication > Password sign-in*, `portal=operator`).

## A. Overview

- **Purpose:** a Fleet Manager works for an Operator and will manage that Operator's drivers and vehicles.
- **Role:** `FLEET_MANAGER`.
- **Capabilities available in the API today:** sign-in, password recovery, session management and the shared APIs (profile, notifications, support, uploads). **There is no Fleet-Manager-specific business API yet**; the backend contains the ownership helpers for it but no route uses them.
- **Authentication:** Bearer access token + `X-Auth-Portal: operator`.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | **Not supported.** The account is created when an Operator appoints the manager (no API for that exists yet). A deprecated route `POST /auth/fleet-manager/signup` still exists, but it creates an **Operator** (`TVDE_OPERATOR`) account, not a Fleet Manager, and answers with a `Deprecation` header. Do not build a Fleet Manager sign-up screen on it. |
| Sign in | `POST /auth/login` + `X-Auth-Portal: operator` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: operator` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_operator` (shared with the Operator portal).
- **ACTIVE membership required.** A Fleet Manager signs in (and refreshes) only while they hold an **ACTIVE** membership of an Operator. With no membership, or a `PENDING`, `SUSPENDED` or `REMOVED` one, login answers `403 FORBIDDEN` "This account is not authorized to sign in to this app." - the **same** message as any other forbidden account, so the UI cannot (and should not) tell which case it is. A wrong password still answers `401`. Refresh after the membership ended answers `401` "Your access has changed. Please sign in again."
- Deprecated: `/auth/fleet-manager/login` (also accepts Operators). It answers with a `Deprecation` header **only when an Operator signs in** through it; a Fleet Manager signing in gets no such header. The other `/auth/fleet-manager/*` password-recovery routes are supported aliases with no header ([SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md#legacy-and-deprecated-routes)).

## C. API reference

There are no Fleet-Manager-only endpoints. The two requests in the Postman folder are **permission-boundary checks** that must return `403`:

### Fleet Manager cannot read Operator onboarding (expected 403)

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/operator/onboarding/status` |
| **Authentication** | Bearer access token |
| **Permission** | `TVDE_OPERATOR` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 05 - Fleet Manager Panel › Permission boundaries › Fleet Manager cannot read Operator onboarding (expected 403) |

Run after logging in with `portal=operator` as a **Fleet Manager** (with an ACTIVE membership). Operator onboarding is owner-only (`TVDE_OPERATOR`), so this must answer `403 FORBIDDEN`.

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Expected result** - `403 FORBIDDEN` (this request exists to show the failure; there is no success response).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | This is the expected result of this request. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### Fleet Manager cannot use Admin APIs (expected 403)

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/users` |
| **Authentication** | Bearer access token |
| **Permission** | `ADMIN`, `SUPER_ADMIN` |
| **Headers** | `Authorization: Bearer <accessToken>` |
| **Query parameters** | None |
| **Postman** | 05 - Fleet Manager Panel › Permission boundaries › Fleet Manager cannot use Admin APIs (expected 403) |

Run as a Fleet Manager. `GET /users` is Admin-only, so the answer must be `403 FORBIDDEN`.

> The same endpoint is also used by another panel with a different body or purpose (see the Postman collection).

**Expected result** - `403 FORBIDDEN` (this request exists to show the failure; there is no success response).

**Error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | This is the expected result of this request. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) for the shared error format.

### APIs from other documents that a Fleet Manager can call

| API | Method | Endpoint | Details |
|---|---|---|---|
| Get my profile | `GET` | `/api/v1/profile/me` | [SHARED-RESOURCES](SHARED-RESOURCES.md#get-my-profile) |
| Save my push (FCM) token | `PATCH` | `/api/v1/users/fcm-token` | [SHARED-RESOURCES](SHARED-RESOURCES.md#save-my-push-fcm-token) |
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

## D. Frontend integration workflow

1. Sign in with `portal=operator`. On `403` show a neutral "Your account cannot use this app. Contact your Operator."
2. Load `GET /profile/me` (`role: "FLEET_MANAGER"`, `profile: null`).
3. Notifications, support tickets and uploads work as for every role ([SHARED-RESOURCES.md](SHARED-RESOURCES.md)).
4. Handle `401` after a membership is suspended or removed: refresh fails, send the user to sign-in.

Screens that manage drivers, vehicles or rides **cannot be built yet** because the endpoints do not exist; check with the backend team before designing them.

## E. Permission restrictions

- **ACTIVE membership** is the only thing that gives a Fleet Manager access. It is checked at **sign-in and at refresh**, not on every request: an access token already issued keeps working until it expires (up to 15 minutes), and the shared APIs do not re-check the membership. So when a membership ends, the lockout takes effect at the next refresh, at most 15 minutes later.
- A Fleet Manager acts for **one** Operator (at most one non-removed membership per account).
- Operator-owner routes (`/operator/onboarding/*`) are `TVDE_OPERATOR`-only: `403` for Fleet Managers.
- Admin and driver/customer APIs: `403`.
- When Operator-scoped routes are added, the backend must resolve the Operator from the membership (never from a client-sent id) and answer `404` for Operators that are not theirs.

## F. Frontend developer notes

- **Headers:** `Authorization`; `X-Auth-Portal: operator` on password routes.
- One browser profile = one `rt_operator` cookie: an Operator and a Fleet Manager cannot be signed in side by side.
- Do not show a different message for "no membership" and "wrong role"; the backend deliberately gives none.
- **Common mistakes:** sending `portal=driver` or `admin`; building signup screens (not supported); expecting a Fleet Manager to use Operator onboarding screens.
