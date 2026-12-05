# Customer Panel Guide

## Navigation

- Capabilities and Modules
- Status Transitions
- APIs Used by This Panel
- A. Overview and B. Authentication flow
- D. Frontend integration workflows
- E. Permission restrictions and F. Frontend developer notes

Related Documentation: Getting Started, Authentication and Roles, Ride Management, Fare and Pricing, Real-time Communication (Socket.IO), Common Workflows, Known Backend Behaviours.

This guide shows what the Customer panel can do and which module page documents each feature. It does not repeat the API reference.

## Capabilities and Modules

| Feature | What the Customer can do | Module page |
|---|---|---|
| Sign-in and sessions | Code sign-in or sign-up, Google, Facebook, Apple, refresh, logout, list and revoke sessions | Authentication and Roles |
| Profile | Read and edit the profile, add a missing e-mail or phone | User and Profile |
| Find drivers and estimate | Nearby drivers on a map, fare estimate per vehicle type | Ride Management, Fare and Pricing |
| Book a ride | Immediate or scheduled ride request | Ride Management |
| Follow a ride | Status, live driver position, chat, share a tracking link | Ride Management, Real-time Communication (Socket.IO) |
| Cancel | Cancel an unfinished ride with a reason | Ride Management |
| Promo codes | Validate a code, use it in the estimate and the request | Promotions and Coupons |
| Recurring rides | Create, list and deactivate recurring profiles | Recurring Rides |
| Reviews | Review the Driver after a completed ride, read reviews about me | Reviews and Ratings |
| Safety | Raise an SOS alert, manage emergency contacts | Safety and SOS |
| Support | Create and follow support tickets | Support |
| Notifications | Inbox, mark as read, save the push token | Notifications |
| Uploads | Upload an avatar | File Upload |

## Status Transitions

| Ride status | Caused by the Customer | Caused by others |
|---|---|---|
| `SCHEDULED` | Requests a ride with `scheduledAt` | The server dispatches it (`REQUESTED`) or cancels it |
| `REQUESTED` | Requests an immediate ride | A Driver accepts (`ACCEPTED`) |
| `ACCEPTED`, `DRIVER_ARRIVED`, `IN_PROGRESS` | Can cancel (`CANCELLED`) or raise an SOS (`EMERGENCY`) | The Driver moves the ride forward |
| `COMPLETED` | Can review the Driver | The Driver completes the ride |
| `CANCELLED` | Cancels with a reason | The Driver, an Admin or the server can also cancel |

The full table of allowed transitions is in Ride Management.

## A. Overview

- **Purpose:** passengers book rides, follow them, rate drivers and contact support.
- **Role:** `CUSTOMER`.
- **Capabilities:** sign in/up with a code or social account; edit profile and add a missing contact; search nearby drivers; estimate fares; request immediate or scheduled rides; recurring rides; validate promo codes; cancel/share rides; SOS; reviews; support tickets and emergency contacts; notifications.
- **Authentication:** Bearer access token (see Authentication and Roles).

## B. Authentication flow

| Step | API | Notes |
|---|---|---|
| Request code | `POST /auth/customer/request-otp` | Send **one** of `email` / `contactNumber` (Portuguese mobile). Returns `authSessionId`, `maskedTarget`, `expiresIn` (300 s). |
| Resend | `POST /auth/customer/resend-otp` | 60 s cooldown; 3 resends per session. |
| Verify | `POST /auth/verify-otp` | `200` existing account, `201` new account (`data.isNewUser`). 5 tries per code, then `429` and a new code is needed. |
| Social | `POST /auth/google`, `/auth/facebook`, `/auth/apple` | Provider token in the body. Sets the 30-day cookie unless `rememberMe: false`. |
| Refresh | `POST /auth/refresh` | Cookie `rt_customer`, empty body. |
| Logout | `POST /auth/logout`, `/auth/logout-all` | |
| Sessions | `GET /auth/sessions`, `DELETE /auth/sessions/:sessionId` | |

- **No password, no password recovery, no `/auth/login`.** `X-Auth-Portal: customer` on a password route is refused (`AUTH_PORTAL_NO_PASSWORD`).
- Portal header: not needed (send `customer` only on refresh/logout when the same browser also holds other portals).
- Cookie: `rt_customer`.

## APIs Used by This Panel

Full request and response details are in the module pages. Endpoints that are shared by several panels appear in each panel.

| API | Method | Endpoint | Module page |
|---|---|---|---|
| Update my profile (Customer) | PATCH | `/api/v1/profile/me` | User and Profile |
| Add a contact (step 1: request code) | POST | `/api/v1/profile/me/contact/request-otp` | User and Profile |
| Add a contact (step 2: verify code) | POST | `/api/v1/profile/me/contact/verify-otp` | User and Profile |
| Find nearby drivers | POST | `/api/v1/rides/search` | Ride Management |
| Estimate fare | POST | `/api/v1/rides/estimate` | Fare and Pricing |
| Request a ride | POST | `/api/v1/rides/request` | Ride Management |
| Create a recurring ride profile | POST | `/api/v1/rides/recurring` | Recurring Rides |
| List my recurring ride profiles | GET | `/api/v1/rides/recurring` | Recurring Rides |
| Deactivate a recurring ride profile | DELETE | `/api/v1/rides/recurring/:id` | Recurring Rides |
| Validate a promo code | POST | `/api/v1/promotions/validate` | Promotions and Coupons |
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
| Customer - Request sign-in code | POST | `/api/v1/auth/customer/request-otp` | Authentication and Roles |
| Customer - Resend sign-in code | POST | `/api/v1/auth/customer/resend-otp` | Authentication and Roles |
| Verify code - Customer sign-in/sign-up and Driver/Operator sign-up | POST | `/api/v1/auth/verify-otp` | Authentication and Roles |
| Customer - Sign in with Google | POST | `/api/v1/auth/google` | Authentication and Roles |
| Customer - Sign in with Facebook | POST | `/api/v1/auth/facebook` | Authentication and Roles |
| Customer - Sign in with Apple | POST | `/api/v1/auth/apple` | Authentication and Roles |
| Refresh access token (cookie) | POST | `/api/v1/auth/refresh` | Authentication and Roles |
| Logout (current session) | POST | `/api/v1/auth/logout` | Authentication and Roles |
| Logout from all devices | POST | `/api/v1/auth/logout-all` | Authentication and Roles |
| List my active sessions | GET | `/api/v1/auth/sessions` | Authentication and Roles |
| Revoke one of my sessions | DELETE | `/api/v1/auth/sessions/:sessionId` | Authentication and Roles |
| Change password | POST | `/api/v1/auth/change-password` | Authentication and Roles |

## D. Frontend integration workflows

**Sign in and keep the session.** Request code -> verify -> store `data.tokens.accessToken` in memory -> `GET /profile/me`. On app start use `POST /auth/refresh`.

**Book a ride (immediate).**
1. (optional) `POST /rides/search` to show nearby drivers on the map.
2. `POST /rides/estimate` with pickup/dropoff (and `vehicleType`, `promoCode`) -> an array of fare breakdowns; show `grandTotal` per vehicle type.
3. `POST /rides/request` with the chosen `vehicleType` and the **same** `estimatedFare` (= the estimate's `grandTotal`) and `promoCode`. A changed fare is refused with `ESTIMATED_FARE_MISMATCH`. The estimate is cached for 5 minutes and each new estimate replaces the previous one, so estimate again for the chosen vehicle type and request within 5 minutes. Keep `data.ride.id`.
4. Poll `GET /rides/:id` (or use the Socket.IO channel, see Real-time Communication (Socket.IO)) for status changes: `REQUESTED` -> `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED` (or `CANCELLED`, `EMERGENCY`).
5. After `COMPLETED`: `POST /reviews`.

**Schedule a ride.** Same as above with `scheduledAt` (ISO date more than 31 minutes ahead). The response has `scheduled: true`; driver search starts 30 minutes before pickup.

**Recurring rides.** `POST /rides/recurring` (weekdays 1-7, `timeOfDay` `HH:MM`, date range) -> `GET /rides/recurring` -> `DELETE /rides/recurring/:id` to stop. Responses: `POST` answers `201` with `data.profile`; `GET` answers `200` with `data.profiles[]` and `data.total`; `DELETE` answers `200` with `data.profile`. Fields, rules and errors are in Recurring Rides (file `MODULE-RECURRING-RIDES.md`).

**Promo codes.** `POST /promotions/validate` returns the discount for a fare. To get the discount on the ride, send the same code to `/rides/estimate` and `/rides/request`.

**Add the missing contact.** A customer who signed in by e-mail can add a phone (and vice versa): `POST /profile/me/contact/request-otp` -> `POST /profile/me/contact/verify-otp`. The phone cannot be changed through `PATCH /profile/me`: a `phone` field in that request is rejected with `422 VALIDATION_ERROR`. Other unknown fields in the body are ignored without an error. See User and Profile.

**Cancel / safety.** `POST /rides/:id/cancel` (reason required), `POST /rides/:id/share`, `POST /safety/sos` (add up to 3 emergency contacts first with `POST /support/emergency-contacts`).

## E. Permission restrictions

- A Customer sees only **their own** rides: `GET /rides/:id` on someone else's ride answers `404` (like a missing ride), while `POST /rides/:id/cancel`, `POST /rides/:id/share` and `POST /safety/sos` with that `rideId` answer `403`. The assigned Driver may also cancel and share the same ride. See Ride ownership (see Ride Management).
- Only Customers can search drivers, estimate, request rides, manage recurring profiles and validate promo codes.
- A Customer cannot reach any Driver, Operator or Admin API (`403`).
- Only one active ride at a time (`409`).
- Rides can be reviewed only when `COMPLETED`, once per participant.

## F. Frontend developer notes

- **Headers:** `Authorization`, `Content-Type: application/json`. Cookies: include credentials on `/auth/*` calls.
- **Validation hints:** `otp` exactly 6 digits; phone is a Portuguese number (the server normalises it); latitude -90..90, longitude -180..180; `preferredLanguage` `en`/`pt`; ticket `subject` 3-150, `description` 10-2000 characters.
- **Uploads:** an avatar must be uploaded to folder `avatars` first and its URL sent as `avatar`.
- **Rate limits:** ride estimate/request 10 per minute; code requests 5 per hour per contact.
- **Common mistakes:** changing the fare between estimate and request; sending both `email` and `contactNumber`; sending `phone` to `PATCH /profile/me` (`422`); using `/auth/login` for customers; reading the refresh token from JavaScript (it is HttpOnly); forgetting `credentials: 'include'` on refresh.
