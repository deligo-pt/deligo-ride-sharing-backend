# TVDE Operator Panel Guide

## Navigation

- Capabilities and Modules
- Status Transitions
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflow: the onboarding wizard
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Getting Started, Authentication and Roles, Operator Onboarding, File Upload, Fleet Management, Common Workflows, Known Backend Behaviours.

This guide shows what the TVDE Operator panel can do and which module page documents each feature. It does not repeat the API reference.

## Capabilities and Modules

| Feature | What the Operator can do | Module page |
|---|---|---|
| Sign-up and sign-in | Sign up with e-mail and password, sign in, password recovery, sessions | Authentication and Roles |
| Onboarding | Business details (IMT licence number), address, bank details, documents, signed submission; IMT dates via `PATCH /operator/licence` | Operator Onboarding |
| Licence renewal | Update the IMT licence issue/expiry dates before they expire | Operator Onboarding |
| Uploads | Photo, documents and signature | File Upload |
| Profile | Read the profile (editing is not supported for this role) | User and Profile |
| Notifications | Review results, push token | Notifications |
| Support | Create and follow support tickets, emergency contacts | Support, Safety and SOS |
| Fleet operations | Driver invitations and association lifecycle, Fleet Manager permissions, licence renewal, own-vehicle management and document management | Fleet Management, Vehicle Management |

## Status Transitions

| Operator status | Meaning | Caused by |
|---|---|---|
| `DRAFT` | Created at sign-up, steps editable | Sign-up |
| `SUBMITTED` | Sent for review, steps locked | The Operator submits |
| `UNDER_REVIEW` | Being reviewed | An Admin |
| `APPROVED` | Approved | An Admin |
| `REJECTED` | Rejected with a reason, steps editable again | An Admin |
| `SUSPENDED` | Blocked, cannot sign in | An Admin |

The Operator can edit steps only in `DRAFT` and `REJECTED`. See Operator Onboarding for the full table.

## A. Overview

- **Purpose:** a TVDE Operator is the **licensed business** that owns drivers and vehicles. The panel covers sign-up, the onboarding/approval application, licence renewal, and Driver–Operator association management.
- **Role:** `TVDE_OPERATOR`.
- **Capabilities available in the API:** sign-up/sign-in, the six-step onboarding application, licence renewal, Driver search/invitations, association review/suspension/termination, Fleet Manager permission management, own-vehicle CRUD/document management/submission/suspension/deactivation, shared APIs (profile, notifications, support, uploads).
- **Not available yet:** Fleet Manager membership creation/removal, vehicle-to-Driver assignment APIs and earnings. Vehicle approval is Admin-only.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | `POST /auth/operator/signup` (`{ email, password }`) -> `POST /auth/verify-otp` (`201`) |
| Resend code | `POST /auth/operator/resend-otp` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: operator` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: operator` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_operator`, **shared with Fleet Managers** (same portal).
- A new Operator account is `PENDING_VERIFICATION` and can use onboarding until an Admin approves it.

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| 1. Onboarding status | GET | `/api/v1/operator/onboarding/status` | Operator Onboarding |
| 2. Save business details | PATCH | `/api/v1/operator/onboarding/business` | Operator Onboarding |
| 3. Save business location | PATCH | `/api/v1/operator/onboarding/location` | Operator Onboarding |
| 4. Save bank details | PATCH | `/api/v1/operator/onboarding/bank` | Operator Onboarding |
| 5. Save documents | PATCH | `/api/v1/operator/onboarding/documents` | Operator Onboarding |
| 6. Submit for review | POST | `/api/v1/operator/onboarding/submit` | Operator Onboarding |
| Licence dates (renewal) | PATCH | `/api/v1/operator/licence` | Operator Onboarding |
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
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | POST | `/api/v1/auth/verify-otp` | Authentication and Roles |
| Operator - Sign up (step 1: send code) | POST | `/api/v1/auth/operator/signup` | Authentication and Roles |
| Operator - Resend sign-up code | POST | `/api/v1/auth/operator/resend-otp` | Authentication and Roles |
| Login - Driver / Operator / Fleet Manager / Admin | POST | `/api/v1/auth/login` | Authentication and Roles |
| Forgot password - request reset code | POST | `/api/v1/auth/forgot-password` | Authentication and Roles |
| Reset password - set a new password with the code | POST | `/api/v1/auth/reset-password` | Authentication and Roles |
| Refresh access token (cookie) | POST | `/api/v1/auth/refresh` | Authentication and Roles |
| Logout (current session) | POST | `/api/v1/auth/logout` | Authentication and Roles |
| Logout from all devices | POST | `/api/v1/auth/logout-all` | Authentication and Roles |
| List my active sessions | GET | `/api/v1/auth/sessions` | Authentication and Roles |
| Revoke one of my sessions | DELETE | `/api/v1/auth/sessions/:sessionId` | Authentication and Roles |
| Change password | POST | `/api/v1/auth/change-password` | Authentication and Roles |

## D. Frontend integration workflow: the onboarding wizard

1. `GET /operator/onboarding/status` -> `data.completedSteps` (`business`, `location`, `bank`, `documents`, `submitted`). Open the wizard at the first incomplete step.
2. `PATCH /operator/onboarding/business`, `/location`, `/bank`: each saves one step and can be repeated.
3. Documents: upload each file (`POST /upload`, folder `fleet-documents`), then `PATCH /operator/onboarding/documents` with the URLs (any subset per call; at least one).
4. `POST /operator/onboarding/submit` with the signature image URL and the two acceptances. The application leaves the editable state. A future `licenceExpiresAt` is required and can be renewed later with `PATCH /operator/licence`.
5. Show the status from `data.operator.status`: `DRAFT` (editable) -> `SUBMITTED` -> `UNDER_REVIEW` -> `APPROVED`; or `REJECTED` (editable again), `SUSPENDED`, `DEACTIVATED`.

An Admin approves or rejects the application (Admin panel > *Approve / Reject a Driver / Operator*).

## E. Permission restrictions

- **Operator ownership:** every onboarding route works on **the signed-in Operator's own record** - there is no Operator id in any URL or body, so one Operator can never read or edit another's data.
- The application is editable only while its status is `DRAFT` or `REJECTED` (otherwise `403`).
- Operator onboarding routes are `TVDE_OPERATOR`-only: a Fleet Manager, Driver or Admin gets `403`.
- Vehicles can be attached to an Operator only when it is `APPROVED`.
- NIF and IMT licence number must be unique across Operators (`409`).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: operator` on login / forgot / reset.
- **Validation:** `iban` is normalised (spaces removed, upper-cased) and format-checked; latitude/longitude ranges; `termsAccepted` and `privacyAccepted` must be exactly `true`; `representativeName` required when `signerType` is `AUTHORIZED_REPRESENTATIVE`.
- **Files:** URLs only, from our storage; JPEG/PNG/WEBP/PDF up to 10 MB.
- **Deprecated:** the old `/fleet/onboarding/*` routes forward to these with renamed fields and a `Deprecation` header. Do not use them in new code.
- **Common mistakes:** expecting a business dashboard API (none yet); submitting before every step is complete; assuming a Fleet Manager can use these routes; sharing a browser profile between an Operator and a Fleet Manager session (same cookie).
