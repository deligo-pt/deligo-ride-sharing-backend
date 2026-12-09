# Common Workflows

## Navigation

- How to Read This Page
- Customer Books a Ride
- Customer Schedules a Ride
- Customer Cancels a Ride
- Driver Signs Up and Submits KYC
- Driver Registers a Vehicle and Goes Online
- Driver Accepts and Completes a Ride
- Operator Onboards
- Admin Reviews a Driver or an Operator
- Fleet Manager Assigns a Vehicle
- SOS Alert
- Support Ticket
- Admin Invites an Administrator
- Recurring Rides

Related Documentation: Ride Management, Fare and Pricing, Driver and KYC, Vehicle Management, Operator Onboarding, Fleet Management, Safety and SOS, Support, Real-time Communication (Socket.IO), Authentication and Roles.

## How to Read This Page

Each workflow lists the API calls in order and the state changes they cause. Request and response details are in the module pages. All calls need `Authorization: Bearer <accessToken>` unless the step says it is public. Socket events are described in Real-time Communication (Socket.IO).

## Customer Books a Ride

Panel: Customer. Pages: Ride Management, Fare and Pricing, Promotions and Coupons.

| Step | Call                                                            | Notes                                                                                                                                                 |
| ---- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `POST /auth/customer/request-otp`, then `POST /auth/verify-otp` | Sign in with a code (public). Keep the access token in memory.                                                                                        |
| 2    | `GET /profile/me`                                               | Load the profile.                                                                                                                                     |
| 3    | `POST /rides/search`                                            | Optional: show nearby available drivers on the map.                                                                                                   |
| 4    | `POST /rides/estimate`                                          | One estimate per `vehicleType`. It is cached for 5 minutes, and a new estimate replaces the previous one.                                             |
| 5    | `POST /promotions/validate`                                     | Optional: check a promo code. An unusable code in the estimate is ignored without an error.                                                           |
| 6    | `POST /rides/request`                                           | Send the same `vehicleType`, the estimate's `grandTotal` as `estimatedFare` and the same `promoCode`. A mismatch gives `400 ESTIMATED_FARE_MISMATCH`. |
| 7    | Socket: connect, `join_ride`                                    | Join the ride room right after the response.                                                                                                          |
| 8    | Socket: `ride_status_updated`                                   | Update the screen on each event. Reload with `GET /rides/:id` after a reconnect.                                                                      |
| 9    | `POST /reviews`                                                 | After `COMPLETED`, rate the Driver.                                                                                                                   |

State changes: `REQUESTED` (dispatched to nearby eligible Drivers) -> `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`. An empty `dispatchedDriverIds` is not an error: the ride stays `REQUESTED` until a Driver accepts or the Customer cancels. A Customer can have only one active ride (`409` otherwise).

## Customer Schedules a Ride

Same as Customer Books a Ride, with `scheduledAt` in the request (UTC with `Z`, more than 31 minutes in the future).

| Step | Call                                     | Notes                                                                                                                                                   |
| ---- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1-5  | As above                                 | Estimate first.                                                                                                                                         |
| 6    | `POST /rides/request` with `scheduledAt` | The ride is created as `SCHEDULED`.                                                                                                                     |
| 7    | `GET /rides?status=SCHEDULED`            | List scheduled rides.                                                                                                                                   |
| 8    | Wait                                     | A background job dispatches the ride 30 minutes before `scheduledAt`. The ride becomes `REQUESTED`, and the Customer then joins the ride room as usual. |

State changes: `SCHEDULED` -> `REQUESTED` (by the server) -> the normal flow, or `SCHEDULED` -> `CANCELLED` (by the Customer, or by the server when dispatch is not possible; the Customer gets a notification).

## Customer Cancels a Ride

| Step | Call                                     | Notes                                                                         |
| ---- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| 1    | `POST /rides/:id/cancel` with a `reason` | Allowed until the ride is `COMPLETED` or `CANCELLED`. The reason is required. |
| 2    | Socket: `ride_status_updated`            | Sent to the ride room with `CANCELLED`.                                       |

State changes: any unfinished status -> `CANCELLED`. A redeemed promo code is released, and the assigned Driver goes back online only if still eligible.

## Driver Signs Up and Submits KYC

Panel: Driver. Pages: Authentication and Roles, Driver and KYC, File Upload.

| Step | Call                                                       | Notes                                                                                    |
| ---- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1    | `POST /auth/driver/signup`                                 | Public. Sends a code by e-mail. Nothing is stored yet.                                   |
| 2    | `POST /auth/verify-otp`                                    | Public. Creates the account (`201`) and signs in. The account is `PENDING_VERIFICATION`. |
| 3    | `GET /kyc/requirements`                                    | Public. The five required documents.                                                     |
| 4    | `POST /upload` (folder `kyc-documents`), once per document | Keep the returned URLs.                                                                  |
| 5    | `POST /kyc/documents`                                      | Send all five documents in one request. KYC becomes `UNDER_REVIEW`.                      |
| 6    | `GET /kyc/status`                                          | Show the status. A notification arrives with the decision.                               |

State changes: `kycStatus` `NOT_SUBMITTED` -> `UNDER_REVIEW` -> `APPROVED` or `REJECTED`. After `REJECTED` the Driver sends step 5 again. Submitting again after approval puts the account back into review. The account becomes `ACTIVE` when approved.

## Driver Registers a Vehicle and Goes Online

| Step | Call                                                           | Notes                                                                                             |
| ---- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1    | `POST /upload` (folders `vehicle-photos`, `vehicle-documents`) | Upload photos and documents first.                                                                |
| 2    | `POST /vehicles`                                               | Registers the vehicle. It starts as `PENDING_REVIEW` and is assigned to the Driver automatically. |
| 3    | `POST /vehicles/photos`                                        | Optional: save photos. This sets the approval back to `PENDING_REVIEW`.                           |
| 4    | Wait for the Admin vehicle review                              | `GET /vehicles/me` shows the approval.                                                            |
| 5    | `GET /drivers/me/eligibility`                                  | Shows `eligible` and the reasons if not.                                                          |
| 6    | `PATCH /profile/me` with `isAvailable: true`                   | Goes online. Refused with `403 DRIVER_NOT_ELIGIBLE` when not eligible.                            |
| 7    | `PATCH /rides/location` on a timer                             | The position is stored so that Customers can find the Driver.                                     |

State changes: vehicle `PENDING_REVIEW` -> `APPROVED` (or rejected or suspended by an Admin). A Driver without a live Operator association cannot become eligible. The association is created through the Part 6 API: the Operator/Fleet Manager invites, the Driver accepts, the Operator confirms (see Fleet Management and `Documents/Part-6/04-WORKFLOWS.md`).

## Driver Accepts and Completes a Ride

Panel: Driver. Pages: Ride Management.

| Step | Call                                                                            | Notes                                                                                   |
| ---- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1    | Notification `RIDE_REQUEST` (socket `notification` or push)                     | Offered to eligible Drivers near the pickup.                                            |
| 2    | `PATCH /rides/:id/accept`                                                       | The first Driver wins. Others get `400` (no longer available). The Driver goes offline. |
| 3    | Socket: `join_ride`, then `driver_location_update`                              | Share the position with the Customer. Keep `PATCH /rides/location` as well.             |
| 4    | `PATCH /rides/:id/status` with `DRIVER_ARRIVED`                                 |                                                                                         |
| 5    | `PATCH /rides/:id/status` with `IN_PROGRESS`                                    |                                                                                         |
| 6    | `PATCH /rides/:id/status` with `COMPLETED`, plus measured distance and duration | The final fare is computed. Without measured values, 1 km and 10 minutes are billed.    |

State changes: `REQUESTED` -> `ACCEPTED` -> `DRIVER_ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`. Steps cannot be skipped (`400`). After completion the Driver goes back online only if still eligible.

## Operator Onboards

Panel: TVDE Operator. Pages: Operator Onboarding, File Upload.

| Step | Call                                                        | Notes                                                                                                      |
| ---- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1    | `POST /auth/operator/signup`, then `POST /auth/verify-otp`  | Public. Creates the account and the Operator record in `DRAFT`. Sign in with `portal=operator` afterwards. |
| 2    | `GET /operator/onboarding/status`                           | Shows the progress.                                                                                        |
| 3    | `PATCH /operator/onboarding/business`                       | Business details.                                                                                          |
| 4    | `PATCH /operator/onboarding/location`                       | Address.                                                                                                   |
| 5    | `PATCH /operator/onboarding/bank`                           | Bank details.                                                                                              |
| 6    | `POST /upload`, then `PATCH /operator/onboarding/documents` | Photo and six documents.                                                                                   |
| 7    | `POST /operator/onboarding/submit`                          | Signature and consent. Status becomes `SUBMITTED`.                                                         |
| 8    | Wait for the Admin decision                                 | A notification arrives.                                                                                    |

State changes: Operator `DRAFT` -> `SUBMITTED` -> `APPROVED` or `REJECTED`. After `REJECTED` the steps are editable again and the Operator submits again.

## Admin Reviews a Driver or an Operator

Panel: Admin or Super Admin. Pages: Driver and KYC, Operator Onboarding.

| Step | Call                                                | Notes                                                                 |
| ---- | --------------------------------------------------- | --------------------------------------------------------------------- |
| 1    | `GET /kyc/pending`                                  | The queue of Drivers and Operators (filter with `role`).              |
| 2    | Review the data                                     | Driver: documents and vehicle. Operator: business data and documents. |
| 3a   | `PATCH /kyc/:id/accept-user`                        | Approves. `:id` is the **user** id.                                   |
| 3b   | `PATCH /kyc/:id/reject-user` with `rejectionReason` | Rejects. The applicant sees the reason.                               |
| 3c   | `PATCH /kyc/:id/block-user`                         | Suspends and signs the user out everywhere.                           |
| 3d   | `PATCH /kyc/:id/unblock-user`                       | Restores the previous status.                                         |
| 4    | `GET /vehicles`, then `PATCH /vehicles/:id/review`  | Review a Driver's vehicle separately.                                 |

State changes: account `PENDING_VERIFICATION` -> `ACTIVE` (approved) or stays `PENDING_VERIFICATION` (rejected); `SUSPENDED` after a block. The applicant is notified in each case.

## Operator or Fleet Manager Associates a Driver

Panels: TVDE Operator or Fleet Manager, then Driver. Pages: Fleet Management, Driver and KYC.

| Step | Call | Notes |
|---|---|---|
| 1 | `GET /operator/drivers` | Find the Driver. `availableForInvitation` shows whether an invitation can be sent. |
| 2 | `POST /upload` with `folder=association-contracts` | Optional at invitation, required before acceptance when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true` (default). |
| 3 | `POST /operator/associations` | Invite with the contract fields. Status `PENDING_ACCEPTANCE`. |
| 4 | Driver: `PATCH /drivers/me/associations/:id/accept` with `{ "consent": true }` | Records explicit consent; status `PENDING_REVIEW` (or `ACTIVE` for a Driver-initiated request the Operator already approved). |
| 5 | `PATCH /operator/associations/:id/confirm` | Operator confirmation; status `ACTIVE` after licence/contract validation. |
| 6 | Driver: `GET /drivers/me/eligibility` | Shows remaining blockers (KYC, vehicle, assignment). |

State changes: `INVITED` -> `PENDING_ACCEPTANCE` -> `PENDING_REVIEW` -> `ACTIVE`; from `ACTIVE` a
suspension or termination request is possible. A Fleet Manager can perform only the actions granted
by the Operator owner. Full details: `Documents/Part-6/04-WORKFLOWS.md`.

## Fleet Manager Assigns a Vehicle

**Still not available as a separate API action.** There is no endpoint to create a Fleet Manager
membership or to assign/unassign a vehicle. The only assignment that exists is created
automatically when a Driver registers a vehicle (see Driver Registers a Vehicle and Goes Online).
Do not design a vehicle-assignment screen until the backend provides it. Driver–Operator
associations are available (see above and Fleet Management).

## SOS Alert

Panels: Customer or Driver raises, Admin handles. Page: Safety and SOS.

| Step | Call                                                       | Notes                                                                         |
| ---- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1    | `POST /support/emergency-contacts`                         | Optional, before any ride: add people who are texted on an alert.             |
| 2    | `POST /safety/sos` with `lat`, `lng` and optional `rideId` | Creates the alert. With a `rideId` the ride becomes `EMERGENCY` when allowed. |
| 3    | Socket: Admin receives `sos_alert`                         | Joined automatically (`admin_security_desk`).                                 |
| 4    | `GET /safety/sos/active`                                   | Admin: load the open alerts (also after a reconnect).                         |
| 5    | `PATCH /safety/sos/:id/resolve`                            | Admin: close the alert.                                                       |

State changes: alert `ACTIVE` -> resolved. Ride `ACCEPTED`, `DRIVER_ARRIVED` or `IN_PROGRESS` -> `EMERGENCY` -> `COMPLETED` or `CANCELLED`. The SOS call does not send `ride_status_updated`: reload the ride with `GET /rides/:id`.

## Support Ticket

| Step | Call                                 | Notes                                     |
| ---- | ------------------------------------ | ----------------------------------------- |
| 1    | `POST /support/tickets`              | Any signed-in role.                       |
| 2    | `GET /support/tickets`               | The caller's tickets (an Admin sees all). |
| 3    | `POST /support/tickets/:id/messages` | The user adds a message.                  |
| 4    | `PATCH /support/admin/tickets/:id`   | Admin updates the status.                 |

See Support for the ticket statuses and the known limits (for example Admins cannot read ticket messages through this API).

## Admin Invites an Administrator

Panel: Admin or Super Admin. Pages: User and Profile.

| Step | Call                                           | Notes                                                                                                                                    |
| ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `POST /auth/admin/create`                      | Needs the signed-in Admin's access token. Body: `firstName`, `lastName`, `email`, `role`. Only a Super Admin can invite a `SUPER_ADMIN`. |
| 2    | The invited person opens the e-mail link       | The link contains a token and is valid for 24 hours.                                                                                     |
| 3    | `POST /auth/admin/set-password`                | Public. Sends the token and the new password.                                                                                            |
| 4    | `POST /auth/login` with `X-Auth-Portal: admin` | Normal sign-in.                                                                                                                          |

If the e-mail is lost: `POST /auth/admin/resend-invite` (public, same answer for every address). State changes: account `PENDING_VERIFICATION` -> `ACTIVE`.

## Recurring Rides

Panel: Customer. Page: Recurring Rides.

| Step | Call                             | Notes                                                                      |
| ---- | -------------------------------- | -------------------------------------------------------------------------- |
| 1    | `POST /rides/recurring`          | Creates the profile (days, `timeOfDay` in UTC, `startDate` and `endDate`). |
| 2    | `GET /rides/recurring`           | Lists the profiles.                                                        |
| 3    | `DELETE /rides/recurring/:id`    | Deactivates a profile.                                                     |
| 4    | `POST /rides/recurring/evaluate` | Admin: runs the scheduler once.                                            |

Needs backend confirmation: nothing in the backend calls the scheduler automatically, so unless an external job calls the evaluate endpoint, recurring profiles create no rides.
