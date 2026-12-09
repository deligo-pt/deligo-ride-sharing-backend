# Known Backend Behaviours

## Navigation

- Authentication and errors
- Rides and fares
- Driver and Operator onboarding
- Admin
- More Behaviours
- Open Questions for the Backend Team

Related Documentation: Getting Started, API Error Handling, Authentication and Roles, Ride Management, Fare and Pricing, Driver and KYC, Fleet Management.

Behaviours of the current backend that a client could easily get wrong. This page is only an index: each row is one sentence and a link to the page that explains it, with the request and response details. If this page and the linked page ever differ, the linked page and the source code win.

## Authentication and errors

| Behaviour | Details |
|---|---|
| An expired or unknown verification session is `404 NOT_FOUND`, not `400`. A wrong code, a contact mismatch and a code past its 5-minute life are `400`. | Code lifetimes and limits (see Authentication and Roles) |
| Only request-rate `429` responses carry `Retry-After`. The code cooldown, hourly code quota, resend limit and wrong-code `429` responses carry none. | Rate-limit errors (see API Error Handling) |
| A verified social e-mail signs in to the existing Customer account with that e-mail, and can remove that account's other sign-in methods and phone when its e-mail was never verified. | Account linking (see Authentication and Roles) |
| Only some legacy routes send a `Deprecation` header; the others are supported aliases. `/auth/fleet-manager/signup` creates an Operator. | Legacy and deprecated routes (see Authentication and Roles) |
| The token error codes `INVALID_TOKEN`, `TOKEN_EXPIRED` and `TOKEN_NOT_ACTIVE` are rare; clients normally see `UNAUTHORIZED`. | Status codes (see API Error Handling) |
| `PATCH /profile/me` has no role guard: an unsupported role gets `400 PROFILE_UPDATE_FAILED`, not `403`. | Update my profile (Customer) (see User and Profile) |
| A Fleet Manager's membership is checked at sign-in and refresh only, not on every request. | Fleet Manager permissions (see Fleet Manager Panel Guide) |

## Rides and fares

| Behaviour | Details |
|---|---|
| The fare estimate is cached per customer for 5 minutes in one slot; each estimate replaces the previous one. A ride request needs an estimate for the same `vehicleType`. | Estimate fare (see Fare and Pricing) |
| An unusable promo code in an estimate is ignored without an error. | Estimate fare (see Fare and Pricing) |
| An empty `dispatchedDriverIds` is not an error: the ride still exists as `REQUESTED`. | Request a ride (see Ride Management) |
| `scheduledAt` must be more than 31 minutes ahead. | Request a ride (see Ride Management) |
| Recurring profiles need `startDate` and `endDate` from the client. | Create a recurring ride profile (see Recurring Rides) |
| The estimate's `vehicleClass` follows the vehicle type; a ride's own `vehicleClass` is always `ECONOMY`. | Estimate fare (see Fare and Pricing), List rides (see Ride Management) |
| Reading someone else's ride is `404`; writing to it (cancel, share, SOS, review, status) is `403`. | Ride ownership (see Ride Management) |
| The allowed ride status transitions. | Ride status transitions (see Ride Management) |
| Sharing a ride creates a tracking link only; it notifies nobody. | Share my live ride (see Ride Management) |
| Completing a ride without measured distance and duration bills 1 km and 10 minutes. | Update ride status (see Ride Management) |
| Accepting a ride takes the driver offline; they come back online after the ride only if still eligible. | Accept a ride (see Ride Management) |

## Driver and Operator onboarding

| Behaviour | Details |
|---|---|
| Submitting KYC again, even after approval, puts the account back into review. | KYC - submit all documents (see Driver and KYC) |
| Editing an approved/expired vehicle or replacing a document sets it back to `PENDING_REVIEW`. | Operator update/document endpoints (see Vehicle Management) |
| Which eligibility gaps block dispatch depends on backend settings; warnings are not returned. | Dispatch policy flags (see Driver and KYC) |
| Operator document URLs only have to come from our storage; the folder is not checked. | Documents (see Operator Onboarding), Uploads (see File Upload) |
| Re-uploading an Operator document creates a new version and supersedes the old one. | Documents and versions (see Operator Onboarding) |

## Admin

| Behaviour | Details |
|---|---|
| `GET /users` without `role` lists every role and includes each user's `fcmToken`. | List users (see User and Profile) |
| `GET /vehicles?status=` is validated against `VehicleApprovalStatus` and a wrong value is `422 VALIDATION_ERROR`. | List vehicles (see Vehicle Management) |
| KYC approve, reject and review answer `409` for a suspended or deactivated account. | Approve a Driver / Operator (see Driver and KYC) |
| The dashboard commission is a fixed 20%; the ledger uses each vehicle type's fee. | Dashboard summary (see Analytics), Financial ledger summary (see Finance and Ledger) |
| CSV export values are not quoted or escaped. | Export a CSV report (see Analytics) |
| Broadcast returns before delivery finishes. | Broadcast a notification (see Notifications) |

## More Behaviours

| Behaviour | Details |
|---|---|
| Datetimes in requests accept only the UTC `Z` form. An offset such as `+01:00` is `422`. A recurring ride's `timeOfDay` is read as UTC. | Getting Started (API Request Conventions), Recurring Rides |
| The `scheduledAt` error text says "30 minutes", but the rule is more than 31 minutes. | Request a ride (see Ride Management) |
| The surge multiplier is stored in a pricing rule but never applied: fares use 1. | Fare and Pricing |
| `RESTRICTED` zones exist in the data but nothing reads them. Only `SURCHARGE` zones change fares. | Fare and Pricing |
| Amounts have no currency field. The code labels amounts in USD, while product text mentions EUR. | Fare and Pricing, Finance and Ledger |
| Nothing in the backend runs the recurring-rides scheduler automatically. Only the Admin endpoint does. | Recurring Rides |
| `GET /drivers/me/eligibility` is not read-only: it records eligibility history and switches a no-longer-qualified Driver offline. | Driver and KYC |
| A Driver can be reviewed through two Admin paths (user review and document review). They lead to the same states but use different ids (user id, document set id, driver profile id). | Driver and KYC |
| Each Operator onboarding step replaces its whole data: an optional field that is left out is cleared. | Operator Onboarding |
| No API creates or removes Fleet Manager **memberships**, and no API assigns/unassigns a Driver-vehicle assignment separately. Vehicle management has a full Part 7 API; Driver vehicle registration/editing is removed. Driver-Operator associations have a full Part 6 API; only the Owner grants Fleet Manager permissions. | Fleet Management, Vehicle Management |
| An SOS alert with a `rideId` moves the ride to `EMERGENCY` but sends no `ride_status_updated` event. | Safety and SOS, Real-time Communication (Socket.IO) |
| Admins cannot read the messages of a support ticket. A ticket's `rideId` is not checked against the creator's rides. | Support |
| Socket rooms are not restored after a reconnect, events are not replayed, and `driver_location_update` does not update the Driver search index. | Real-time Communication (Socket.IO) |

## Open Questions for the Backend Team

These items could not be confirmed from the backend code and are marked as "Needs backend confirmation" in the pages.

| Question | Page |
|---|---|
| Which currency must the UI show? | Fare and Pricing |
| Is surge pricing planned, and should the Admin pricing screen offer it? | Fare and Pricing |
| Who runs the recurring-rides scheduler (an external job)? | Recurring Rides |
| Does a public tracking page exist behind the share-ride link? | Ride Management |
| How is payment collected? No payment API exists in the backend. | Finance and Ledger |
| Are the Fleet Manager and Operator management APIs planned? | Fleet Management |
| Is a time zone applied to the analytics trends? | Analytics |
| Production and staging base URLs. | Getting Started |
