# Fleet Management

## Navigation

- Module Purpose
- Current Status of the API
- Panels That Use This Module
- Data Model
- Membership and Sign-in
- Permission Boundaries
- APIs a Fleet Manager Can Use Today
- Planned Capabilities Without an API
- Related Modules and Frontend Implementation Notes

Related Documentation: Operator Onboarding, Driver and KYC, Vehicle Management, Authentication and Roles, Fleet Manager Panel Guide, Common Workflows.

## Module Purpose

Fleet Management is the part of the platform where an approved TVDE Operator organises its people and cars: Fleet Managers who work for the Operator, Drivers associated with the Operator, and the vehicles assigned to those Drivers.

## Current Status of the API

**There is no Fleet Management business API today.** No route lets anyone create or change a Fleet Manager membership, a Driver-Operator association or a Driver-vehicle assignment, and no route lists an Operator's drivers or vehicles. The data model and some helpers exist in the backend, but no route uses them. This page documents what is real so that screens are not designed against endpoints that do not exist.

| Capability | Status |
|---|---|
| Fleet Manager sign-in, refresh, logout, sessions, password recovery | Available (see Authentication and Roles) |
| Shared APIs (profile, notifications, support, uploads) | Available |
| Invite or create a Fleet Manager | Not available. No route creates a Fleet Manager account. `POST /auth/fleet-manager/signup` is deprecated and creates an **Operator** account. |
| Create, suspend or remove a membership | Not available. Memberships can exist only as database records (for example from data migration or manual setup). |
| Associate a Driver with an Operator | Not available. The association exists only as a database record (the development seed data creates some). |
| List an Operator's drivers or vehicles | Not available |
| Assign or unassign a vehicle for a Driver | Not available as a separate action. A vehicle is assigned automatically when a Driver registers it (see Vehicle Management). |
| Operator-scoped rides, finance or analytics | Not available |

Needs backend confirmation: when these APIs are planned.

## Panels That Use This Module

| Panel | What it can do today |
|---|---|
| Fleet Manager Panel | Sign in (with an active membership), use the shared APIs. Nothing else. |
| TVDE Operator Panel | Nothing here today. The Operator cannot invite managers or drivers through the API. |
| Driver Panel | Is affected by its association and assignment: they decide whether the Driver passes the eligibility check (see Driver and KYC). |
| Admin Panel and Super Admin Panel | No Fleet-specific API. Admins see the data only indirectly (for example the vehicle list and the Driver list). |

## Data Model

| Record | Statuses | Meaning |
|---|---|---|
| Operator member | `PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED` | Links a Fleet Manager account to an Operator. Only `ACTIVE` gives access. |
| Driver-Operator association | `PENDING`, `ACTIVE`, `SUSPENDED`, `REJECTED`, `TERMINATED` | Links a Driver to an Operator. An `ACTIVE` association is needed for dispatch when the backend requires an approved Operator (see Dispatch policy flags in Driver and KYC). |
| Driver-vehicle assignment | `PENDING`, `ACTIVE`, `TERMINATED` | Links a Driver to a vehicle. A Driver and a vehicle can each have only one `ACTIVE` assignment. |

## Membership and Sign-in

- A Fleet Manager signs in with `X-Auth-Portal: operator`, the same portal as the Operator, and uses the cookie `rt_operator`.
- Sign-in and token refresh succeed only while the account has an `ACTIVE` membership. Without a membership, or with a `PENDING`, `SUSPENDED` or `REMOVED` one, sign-in answers `403 FORBIDDEN` with the message "This account is not authorized to sign in to this app." This is the same answer as for any other account that may not use the app, so the UI cannot and should not say which case applies.
- A wrong password still answers `401`. A refresh after the membership ended answers `401` ("Your access has changed. Please sign in again.").
- The membership is checked at sign-in and refresh only, not on every request. An access token that is already issued keeps working until it expires (15 minutes) unless the sessions are revoked.

## Permission Boundaries

| Request | Result for a Fleet Manager |
|---|---|
| `GET /api/v1/operator/onboarding/status` and the other onboarding calls | `403 FORBIDDEN`. Onboarding is for the Operator owner (`TVDE_OPERATOR`) only. |
| `GET /api/v1/users` and other Admin APIs | `403 FORBIDDEN`. |
| `GET /api/v1/profile/me` | `200`, with `role: "FLEET_MANAGER"` and `profile: null`. |
| `PATCH /api/v1/profile/me` | `400 PROFILE_UPDATE_FAILED`. Profile editing is not supported for this role. |

## APIs a Fleet Manager Can Use Today

All of these are documented in other pages.

| Area | APIs | Page |
|---|---|---|
| Sign-in and sessions | Login, forgot and reset password, refresh, logout, logout all, list and revoke sessions, change password | Authentication and Roles |
| Profile | Get my profile, save my push token | User and Profile, Notifications |
| Notifications | List, mark one, mark all as read | Notifications |
| Support | Create and list tickets, add a message, emergency contacts | Support, Safety and SOS |
| Reviews | Reviews about me | Reviews and Ratings |
| Files | Upload a single file, upload several files | File Upload |

## Planned Capabilities Without an API

The backend schema and helpers suggest the following features, but **none can be built until the endpoints exist**. Do not design screens that depend on them without confirming with the backend team.

- Operator invites or removes a Fleet Manager.
- Operator or Fleet Manager lists drivers and vehicles of the Operator.
- Operator or Fleet Manager approves a Driver association and assigns vehicles.
- Operator-scoped rides, earnings and reports.

The helper functions that would enforce "who may act for which Operator" and the two guard middlewares for approved Operators and active Fleet Managers are not used by any route today (Needs backend confirmation).

## Related Modules

- Operator Onboarding: the Operator that a Fleet Manager would work for.
- Driver and KYC: eligibility depends on the association and the assignment.
- Vehicle Management: a vehicle registered by a Driver with an active association is attached to that Operator, and the Operator must be approved.
- Authentication and Roles: the portal, the membership check and sessions.

## Frontend Implementation Notes

- Show a neutral "Your account cannot use this app. Contact your Operator." message on a sign-in `403`.
- After sign-in, load the profile (`role: "FLEET_MANAGER"`, `profile: null`) and build only the shared screens (notifications, support, files).
- Handle `401` after a membership is suspended or removed: the refresh fails, so send the user to sign-in.
