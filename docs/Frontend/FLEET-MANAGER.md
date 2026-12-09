# Fleet Manager Panel Guide

## Navigation

- Capabilities and Modules
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflow
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Getting Started, Authentication and Roles, Fleet Management, Operator Onboarding, Common Workflows, Known Backend Behaviours.

This guide shows what the Fleet Manager panel can do and which module page documents each feature. **There is no Fleet Manager business API today**: the panel can only sign in and use the shared APIs.

## Capabilities and Modules

| Feature | What the Fleet Manager can do | Module page |
|---|---|---|
| Sign-in and sessions | Sign in with an active membership, refresh, logout, sessions, password recovery | Authentication and Roles |
| Profile | Read the profile (`profile: null`) | User and Profile |
| Notifications | Inbox and push token | Notifications |
| Support | Tickets and emergency contacts | Support, Safety and SOS |
| Uploads | Upload files | File Upload |
| Drivers and associations | Available with the Operator's granted permissions (list Drivers, invite, review, suspend, reinstate, terminate) | Fleet Management |
| Vehicles | Available through `VEHICLE_*` permissions: list, create, update, documents, submit, suspend, deactivate | Vehicle Management |

## Status Transitions

| What | Values | Effect on the Fleet Manager |
|---|---|---|
| Membership | `PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED` | Sign-in and refresh work only with `ACTIVE` |

The requests that a Fleet Manager must not be able to make (Operator onboarding, Admin APIs) answer `403`. They are listed under Permission Boundaries in Fleet Management.

## A. Overview

- **Purpose:** a Fleet Manager works for an Operator and will manage that Operator's drivers and vehicles.
- **Role:** `FLEET_MANAGER`.
- **Capabilities available in the API today:** sign-in, password recovery, session management, Driver/association APIs and Part 7 vehicle APIs according to the Owner's granted permissions. A `VEHICLE_VIEW`-only Fleet Manager can read vehicles but cannot create, edit, upload documents, suspend or deactivate.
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
- Deprecated: `/auth/fleet-manager/login` (also accepts Operators). It answers with a `Deprecation` header **only when an Operator signs in** through it; a Fleet Manager signing in gets no such header. The other `/auth/fleet-manager/*` password-recovery routes are supported aliases with no header (Legacy and deprecated routes (see Authentication and Roles)).

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| Get my profile | GET | `/api/v1/profile/me` | User and Profile |
| Save my push (FCM) token | PATCH | `/api/v1/users/fcm-token` | Notifications |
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

## D. Frontend integration workflow

1. Sign in with `portal=operator`. On `403` show a neutral "Your account cannot use this app. Contact your Operator."
2. Load `GET /profile/me` (`role: "FLEET_MANAGER"`, `profile: null`).
3. Notifications, support tickets and uploads work as for every role (Shared Resources).
4. Handle `401` after a membership is suspended or removed: refresh fails, send the user to sign-in.

Driver/association screens and vehicle screens can be built with the permissions listed in Fleet Management and Vehicle Management. Ride and assignment screens still depend on future assignment APIs.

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
