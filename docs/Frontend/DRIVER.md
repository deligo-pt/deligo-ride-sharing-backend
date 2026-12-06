# Driver Panel Guide

## Navigation

- Capabilities and Modules
- Status Transitions
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflows
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Getting Started, Authentication and Roles, Driver and KYC, Vehicle Management, Ride Management, Real-time Communication (Socket.IO), Common Workflows, Known Backend Behaviours.

This guide shows what the Driver panel can do and which module page documents each feature. It does not repeat the API reference.

## Capabilities and Modules

| Feature | What the Driver can do | Module page |
|---|---|---|
| Sign-up and sign-in | Sign up with e-mail and password, sign in, password recovery, sessions | Authentication and Roles |
| KYC | Read the required documents, submit documents, follow the status | Driver and KYC, File Upload |
| Vehicle | Register, read, update and add photos to the vehicle | Vehicle Management |
| Eligibility and online switch | Check why rides cannot be received, go online or offline | Driver and KYC |
| Dashboard and history | Dashboard data and trip history | Driver and KYC |
| Rides | Receive requests, accept, arrive, start, complete, send location | Ride Management, Real-time Communication (Socket.IO) |
| Cancel and share | Cancel an assigned ride, share a tracking link | Ride Management |
| Reviews | Review the Customer, read reviews about me | Reviews and Ratings |
| Safety | Raise an SOS alert, manage emergency contacts | Safety and SOS |
| Support | Create and follow support tickets | Support |
| Notifications | Ride requests and review results, push token | Notifications |
| Uploads | KYC documents, vehicle photos and documents | File Upload |

## Status Transitions

| What | Transition | Caused by |
|---|---|---|
| KYC | `NOT_SUBMITTED` -> `UNDER_REVIEW` -> `APPROVED` or `REJECTED` | The Driver submits, an Admin decides |
| Account | `PENDING_VERIFICATION` -> `ACTIVE` | KYC approval |
| Vehicle approval | `PENDING_REVIEW` -> `APPROVED`, `REJECTED` or `SUSPENDED` | The Driver registers or edits (back to `PENDING_REVIEW`), an Admin reviews |
| Availability | offline to online, and back | The Driver (needs eligibility to go online). Accepting a ride takes the Driver offline. |
| Ride | `REQUESTED` -> `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED` | The Driver accepts and updates the status step by step |

A Driver can go online only after KYC and vehicle approval and with a live Operator association (see Fleet Management and the Driver–Operator Association documentation).

## A. Overview

- **Purpose:** drivers register, pass KYC, register a vehicle, go online and serve rides.
- **Role:** `DRIVER`.
- **Capabilities:** sign-up/sign-in; KYC documents; vehicle registration and photos; eligibility check; availability and location; accept rides and move them through their statuses; trip history; reviews, support, notifications.
- **Authentication:** Bearer access token + `X-Auth-Portal: driver` on password routes.
- **Driver–Operator association.** An approved Operator (or an authorised Fleet Manager) invites the Driver; the Driver reviews the contract and accepts or rejects it at `PATCH /drivers/me/associations/:id/accept` or `…/reject`. A Driver may also request an Operator when `ALLOW_DRIVER_INITIATED_ASSOCIATION` is enabled. Suspension and termination are managed through the same association endpoints. A Driver with no live association stays ineligible with `OPERATOR_ASSOCIATION_MISSING`.

## B. Authentication flow

| Step | API |
|---|---|
| Sign up | `POST /auth/driver/signup` (`{ email, password }`) -> `POST /auth/verify-otp` (`201`) |
| Resend code | `POST /auth/driver/resend-otp` |
| Sign in | `POST /auth/login` + `X-Auth-Portal: driver` |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` + `X-Auth-Portal: driver` |
| Refresh / logout / sessions / change password | `/auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/sessions`, `/auth/change-password` |

- Cookie: `rt_driver` (1 day, or 30 days with `rememberMe`). Native driver apps should send `X-Client-Platform: mobile` to receive the refresh token in the JSON.
- A new driver is `PENDING_VERIFICATION`: they **can** sign in and use the onboarding APIs, but cannot go online until approved and eligible.

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| My driver dashboard | GET | `/api/v1/drivers/me` | Driver and KYC |
| Am I eligible to receive rides? | GET | `/api/v1/drivers/me/eligibility` | Driver and KYC |
| My trip history | GET | `/api/v1/drivers/me/history` | Driver and KYC |
| Update my profile / go online or offline (Driver) | PATCH | `/api/v1/profile/me` | Driver and KYC |
| KYC - list required documents | GET | `/api/v1/kyc/requirements` | Driver and KYC |
| KYC - my status | GET | `/api/v1/kyc/status` | Driver and KYC |
| KYC - submit all documents | POST | `/api/v1/kyc/documents` | Driver and KYC |
| KYC - my submitted documents | GET | `/api/v1/kyc/documents/me` | Driver and KYC |
| Register my vehicle | POST | `/api/v1/vehicles` | Vehicle Management |
| My vehicle | GET | `/api/v1/vehicles/me` | Vehicle Management |
| Update my vehicle | PATCH | `/api/v1/vehicles` | Vehicle Management |
| Save vehicle photos | POST | `/api/v1/vehicles/photos` | Vehicle Management |
| Update my live location | PATCH | `/api/v1/rides/location` | Ride Management |
| Accept a ride | PATCH | `/api/v1/rides/:id/accept` | Ride Management |
| Update ride status | PATCH | `/api/v1/rides/:id/status` | Ride Management |
| Get my profile | GET | `/api/v1/profile/me` | User and Profile |
| Save my push (FCM) token | PATCH | `/api/v1/users/fcm-token` | Notifications |
| List rides | GET | `/api/v1/rides` | Ride Management |
| Get one ride | GET | `/api/v1/rides/:id` | Ride Management |
| Cancel my ride | POST | `/api/v1/rides/:id/cancel` | Ride Management |
| Share my live ride | POST | `/api/v1/rides/:id/share` | Ride Management |
| Trigger an SOS alert | POST | `/api/v1/safety/sos` | Safety and SOS |
| Review a completed ride | POST | `/api/v1/reviews` | Reviews and Ratings |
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
| Driver - Sign up (step 1: send code) | POST | `/api/v1/auth/driver/signup` | Authentication and Roles |
| Driver - Resend sign-up code | POST | `/api/v1/auth/driver/resend-otp` | Authentication and Roles |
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

**Onboarding wizard**
1. Sign up and verify the code.
2. `GET /kyc/requirements` -> the five documents (`DRIVING_LICENSE` needs an expiry date).
3. For each document: `POST /upload` with `folder=kyc-documents` -> keep `data.url`.
4. `POST /kyc/documents` with **all five** documents. Poll `GET /kyc/status` / `GET /kyc/documents/me` until an Admin decides.
5. `POST /vehicles` and `POST /vehicles/photos` (photos from folder `vehicle-photos`). The API allows this at any time, before or after KYC approval; only dispatch eligibility needs the KYC approval.
6. `GET /drivers/me/eligibility` -> if `eligible` is false, show each `reasons[].message` (switch on `reasons[].code`).
7. **Association:** a Driver with no live association gets `OPERATOR_ASSOCIATION_MISSING`. Show "Waiting for an Operator" and wait for an invitation (`GET /drivers/me/associations`). An invitation can be accepted or rejected from the Driver panel; an approved Driver-initiated request is accepted the same way. Show `warnings[]` separately from blocking `reasons[]`.
8. If the Driver later edits the vehicle or its photos, the vehicle returns to `PENDING_REVIEW` and `VEHICLE_NOT_APPROVED` appears until an Admin approves it again.

**Going online.** `PATCH /profile/me` with `{ "isAvailable": true }`. A `403 DRIVER_NOT_ELIGIBLE` carries the reasons in `errorSources[].path`. While online, send `PATCH /rides/location` periodically.

**Serving a ride.** `PATCH /rides/:id/accept` -> `PATCH /rides/:id/status` with `DRIVER_ARRIVED`, then `IN_PROGRESS`, then `COMPLETED` with the measured `actualDistanceKm` and `actualDurationMinutes` (and tolls, waiting time if any; without the measurements the fare is computed on 1 km / 10 minutes). Cancel with `POST /rides/:id/cancel`. Accepting a ride takes the Driver offline; after the ride ends the Driver is put back online only if still eligible, otherwise they must go online again.

**History and dashboard.** `GET /drivers/me` (profile, KYC set, current vehicle), `GET /drivers/me/history?page=&limit=` (`data.items` + `data.pagination`).

## E. Permission restrictions

- Driver-only APIs refuse every other role (`403`).
- **Driver–Operator association:** a Driver may have one live association with an Operator. When it is `ACTIVE` (or `TERMINATION_REQUESTED`), a newly registered vehicle is created under that Operator, which must be `APPROVED`. Driver endpoints: `GET /drivers/me/associations`, `PATCH …/:id/accept`, `…/:id/reject`, `…/:id/termination-request`, `…/:id/termination-confirm`, `…/:id/termination-decline`; `GET /drivers/me/available-operators` lists Operators for an optional Driver-initiated request.
- **Driver-vehicle assignment:** registering a vehicle creates the Driver's ACTIVE assignment. A vehicle managed by an Operator **cannot be edited by the Driver** (`403`). One ACTIVE vehicle per driver.
- **Eligibility-controlled operations:** going online, being listed in nearby-driver searches and accepting a ride all re-check eligibility from the database. Going **offline** is always allowed.
- **Rides - what a Driver can do on someone else's ride** (see Ride ownership: which status you get (see Ride Management) for the full table):
  - `GET /rides` lists only rides assigned to this Driver; `GET /rides/:id` on any other ride answers `404` (same as a missing ride).
  - `PATCH /rides/:id/status` works only on the assigned ride: `403 FORBIDDEN` otherwise.
  - `POST /rides/:id/cancel` and `POST /rides/:id/share` are allowed for the **assigned Driver** (as well as the Customer) and answer `403` for any other ride; `POST /safety/sos` with a `rideId` is allowed on the Driver's own ride and answers `403` otherwise.
  - `PATCH /rides/:id/accept` is the only call that takes a ride that is not yet assigned to the Driver (`REQUESTED` rides).

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`; `X-Auth-Portal: driver` on login / forgot / reset.
- **Files:** upload first, then send URLs. KYC documents must come from `kyc-documents`, vehicle photos from `vehicle-photos` (max 5), vehicle documents from `vehicle-documents`.
- **Validation:** `vehicleClass` `ECONOMY|COMFORT|PREMIUM`; `vehicleType` `SUV|Sedan|Hatchback|Micro|Motorcycle|PickupTruck` (case-sensitive); `year` 1990..next year; ISO 8601 for expiry dates; licence plate must be unique.
- **Do not display** `data.message` of `POST /kyc/documents`: it says "7 documents" although five are required (use the outer `message`).
- **Common mistakes:** sending fewer than five KYC documents; using a URL from the wrong upload folder; trying to go online before eligibility; forgetting `X-Auth-Portal`; treating `PENDING_VERIFICATION` as blocked (it is the normal onboarding state).
