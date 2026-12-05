# Known Backend Behaviours

Behaviours of the current backend that a client could easily get wrong. This page is only an index: each row is one sentence and a link to the page that explains it, with the request and response details. If this page and the linked page ever differ, the linked page and the source code win.

## Authentication and errors

| Behaviour | Details |
|---|---|
| An expired or unknown verification session is `404 NOT_FOUND`, not `400`. A wrong code, a contact mismatch and a code past its 5-minute life are `400`. | [Code lifetimes and limits](SHARED-AUTHENTICATION.md#code-lifetimes-and-limits) |
| Only request-rate `429` responses carry `Retry-After`. The code cooldown, hourly code quota, resend limit and wrong-code `429` responses carry none. | [Rate-limit errors](API-ERROR-HANDLING.md#6-rate-limit-errors-429) |
| A verified social e-mail signs in to the existing Customer account with that e-mail, and can remove that account's other sign-in methods and phone when its e-mail was never verified. | [Account linking](SHARED-AUTHENTICATION.md#account-linking-customer-social-sign-in) |
| Only some legacy routes send a `Deprecation` header; the others are supported aliases. `/auth/fleet-manager/signup` creates an Operator. | [Legacy and deprecated routes](SHARED-AUTHENTICATION.md#legacy-and-deprecated-routes) |
| The token error codes `INVALID_TOKEN`, `TOKEN_EXPIRED` and `TOKEN_NOT_ACTIVE` are rare; clients normally see `UNAUTHORIZED`. | [Status codes](API-ERROR-HANDLING.md#2-status-codes-and-code-values) |
| `PATCH /profile/me` has no role guard: an unsupported role gets `400 PROFILE_UPDATE_FAILED`, not `403`. | [Update my profile (Customer)](CUSTOMER.md#update-my-profile-customer) |
| A Fleet Manager's membership is checked at sign-in and refresh only, not on every request. | [Fleet Manager permissions](FLEET-MANAGER.md#e-permission-restrictions) |

## Rides and fares

| Behaviour | Details |
|---|---|
| The fare estimate is cached per customer for 5 minutes in one slot; each estimate replaces the previous one. A ride request needs an estimate for the same `vehicleType`. | [Estimate fare](CUSTOMER.md#estimate-fare) |
| An unusable promo code in an estimate is ignored without an error. | [Estimate fare](CUSTOMER.md#estimate-fare) |
| An empty `dispatchedDriverIds` is not an error: the ride still exists as `REQUESTED`. | [Request a ride](CUSTOMER.md#request-a-ride) |
| `scheduledAt` must be more than 31 minutes ahead. | [Request a ride](CUSTOMER.md#request-a-ride) |
| Recurring profiles need `startDate` and `endDate` from the client. | [Create a recurring ride profile](CUSTOMER.md#create-a-recurring-ride-profile) |
| The estimate's `vehicleClass` follows the vehicle type; a ride's own `vehicleClass` is always `ECONOMY`. | [Estimate fare](CUSTOMER.md#estimate-fare), [List rides](SHARED-RESOURCES.md#list-rides) |
| Reading someone else's ride is `404`; writing to it (cancel, share, SOS, review, status) is `403`. | [Ride ownership](SHARED-RESOURCES.md#ride-ownership-which-status-you-get) |
| The allowed ride status transitions. | [Ride status transitions](SHARED-RESOURCES.md#ride-status-transitions) |
| Sharing a ride creates a tracking link only; it notifies nobody. | [Share my live ride](SHARED-RESOURCES.md#share-my-live-ride) |
| Completing a ride without measured distance and duration bills 1 km and 10 minutes. | [Update ride status](DRIVER.md#update-ride-status) |
| Accepting a ride takes the driver offline; they come back online after the ride only if still eligible. | [Accept a ride](DRIVER.md#accept-a-ride) |

## Driver and Operator onboarding

| Behaviour | Details |
|---|---|
| Submitting KYC again, even after approval, puts the account back into review. | [KYC - submit all documents](DRIVER.md#kyc---submit-all-documents) |
| Updating a vehicle or saving photos sets its approval back to `PENDING_REVIEW`. | [Update my vehicle](DRIVER.md#update-my-vehicle), [Save vehicle photos](DRIVER.md#save-vehicle-photos) |
| Which eligibility gaps block dispatch depends on backend settings; warnings are not returned. | [Dispatch policy flags](DRIVER.md#dispatch-policy-flags) |
| Operator document URLs only have to come from our storage; the folder is not checked. | [Documents](TVDE-OPERATOR.md#5-save-documents), [Uploads](SHARED-RESOURCES.md) |
| Re-uploading an Operator document creates a new version and supersedes the old one. | [Documents and versions](TVDE-OPERATOR.md#5-save-documents) |

## Admin

| Behaviour | Details |
|---|---|
| `GET /users` without `role` lists every role and includes each user's `fcmToken`. | [List users](ADMIN.md#list-users) |
| `GET /vehicles?status=` is not validated: a wrong value is `400 DATABASE_VALIDATION_ERROR`. | [List vehicles](ADMIN.md#list-vehicles) |
| KYC approve, reject and review answer `409` for a suspended or deactivated account. | [Approve a Driver / Operator](ADMIN.md#approve-a-driver--operator) |
| The dashboard commission is a fixed 20%; the ledger uses each vehicle type's fee. | [Dashboard summary](ADMIN.md#dashboard-summary), [Financial ledger summary](ADMIN.md#financial-ledger-summary) |
| CSV export values are not quoted or escaped. | [Export a CSV report](ADMIN.md#export-a-csv-report) |
| Broadcast returns before delivery finishes. | [Broadcast a notification](ADMIN.md#broadcast-a-notification) |
