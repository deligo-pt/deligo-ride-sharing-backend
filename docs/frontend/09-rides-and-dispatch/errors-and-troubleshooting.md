# Rides: Errors and Troubleshooting

## 1. Common errors

| Status | `code` | Cause | UI |
|---|---|---|---|
| `400` | `INVALID_PICKUP_LOCATION` / `INVALID_DESTINATION` | Bad or identical/too-close points | Fix on the map |
| `400` | `ESTIMATED_FARE_MISMATCH` | Quote/promo/surcharges changed | Request a new estimate |
| `400` | `PAYMENT_METHOD_REQUIRED` | Policy requires a method and neither `paymentMethod` nor `paymentMethodReference` was sent | Send `paymentMethod: "CARD"` |
| `400` | `RIDE_SERVICE_AREA_UNAVAILABLE` | Pickup/service area not served | Explain and disable booking |
| `400` | `RIDE_FINAL_TELEMETRY_INVALID` | Final distance/duration/tolls/waiting is negative, over the cap, or an unreasonable estimate deviation | Re-measure; do not retry the same values |
| `400` | `RIDE_ARRIVAL_LOCATION_REQUIRED` | Arrival has no submitted and no last recorded location | Send `lat`/`lng` or update location first |
| `400` | `RIDE_ARRIVAL_LOCATION_INVALID` | Arrival coordinates invalid | Fix the GPS payload |
| `400` | `RIDE_DRIVER_NOT_AT_PICKUP` | Driver is outside the pickup radius | Move to pickup and retry |
| `401` | `UNAUTHORIZED` | Token expired/revoked | Refresh/sign in |
| `403` | `RBAC_ROLE_FORBIDDEN` / `RBAC_PERMISSION_DENIED` | Role route, or a missing `admin:*` or Fleet Manager permission | Hide action |
| `403` | `DRIVER_NOT_ELIGIBLE` | Eligibility/association/vehicle/licence refused | Show reasons from `errorSources` |
| `403` | `RIDE_ACCESS_DENIED` / `RIDE_DRIVER_NOT_ASSIGNED` | Not the owner/assigned Driver/Operator | Hide action |
| `403` | `RIDE_CANCELLATION_NOT_ALLOWED` | Stage or actor does not allow it (for example an `IN_PROGRESS` or `EMERGENCY` ride) | Hide cancel or explain |
| `404` | `RIDE_NOT_FOUND` | Ride missing/not visible | Reload |
| `409` | `DUPLICATE_RIDE_REQUEST` | Active ride or idempotency key reuse | Show existing ride / new key |
| `409` | `RIDE_ALREADY_STARTED` | Duplicate start | Show trip |
| `409` | `RIDE_ALREADY_COMPLETED` | Cancel after completion | Show completed ride |
| `409` | `RIDE_ALREADY_ASSIGNED` / `DRIVER_NOT_AVAILABLE` | Another Driver won / offline-busy | Refresh |
| `409` | `INVALID_RIDE_STATUS` / `INVALID_RIDE_TRANSITION` | Operation not valid now | Refresh and recalc actions |
| `409` | `RIDE_OPERATION_CONFLICT` | Concurrent change | Refresh, retry idempotently |
| `409` | `PAYMENT_NOT_READY` | Wallet balance/currency | Top up or change method |
| `422` | `RIDE_CASH_NOT_SUPPORTED` | `paymentMethod: "CASH"` | Remove the cash option |
| `409` | `RIDE_PAYMENT_REQUIRED` | Assigning or starting a ride whose payment is missing, expired or refunded | Driver: do not start, refresh. Admin: ask the customer to pay |
| `409` | `PAYMENT_RIDE_NOT_PAYABLE` | Paying a cancelled, expired or no-driver ride | Refresh the ride; book again |
| `422` | `VALIDATION_ERROR` | Coordinates/count/reason | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Ride request limit | Wait |
| `503` | `RIDE_SERVICE_UNAVAILABLE` | Pricing/routing dependency down | Retry |

## 2. Booking

### "Estimated fare does not match the latest estimate"

Use `grandTotal` from the most recent estimate and send the same `vehicleType`/`promoCode`, or omit
`estimatedFare` and let the backend quote.

### "You already have an active ride"

`409 DUPLICATE_RIDE_REQUEST`. The customer has a ride in an active status. Load it instead of
creating another.

### Idempotency

Always send `Idempotency-Key` on create. Retries with the same key + body are safe; a changed body
with the same key is a `409`. Replay is checked before quote resolution, so it works after the fare
cache expires. Generate a new UUID when the user edits the request.

### Scheduled ride not dispatching

Dispatch starts 30 minutes before the pickup. The ride may retry while the customer is busy; it can
be cancelled after the grace window.

## 3. Driver acceptance

### `DRIVER_NOT_ELIGIBLE`

Re-run `GET /api/v1/drivers/me/eligibility`. Common causes: association, vehicle, documents, Operator
licence, active ride. Show the reason list; do not infer eligibility from the online toggle.

### `DRIVER_NOT_AVAILABLE`

Offline, busy, or already on another ride. Go online after eligibility passes.

### `RIDE_ALREADY_ASSIGNED`

The ride already has an active Driver. An offer acceptance never reassigns it; only the Admin or
internal Dispatch reassignment flow can. Refresh and move on.

### Arrival location errors

For `arrived`, send `{ "lat", "lng" }` within the configured pickup radius (default 200 m). If omitted,
the server falls back to the Driver's last location. Missing -> `RIDE_ARRIVAL_LOCATION_REQUIRED`;
invalid -> `RIDE_ARRIVAL_LOCATION_INVALID`; too far -> `RIDE_DRIVER_NOT_AT_PICKUP`.

## 4. Trip actions

Allowed path: `DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`.
Direct arrival from `DRIVER_ASSIGNED` is accepted. Do not skip start.

- Duplicate start: `409 RIDE_ALREADY_STARTED`; show the in-progress trip.
- Duplicate completion: `200` with `alreadyCompleted: true`; show the completion screen.
- Final distance/duration/tolls/waiting outlier: `400 RIDE_FINAL_TELEMETRY_INVALID`; the ride stays
  `IN_PROGRESS`.
- Concurrent change: `409 RIDE_OPERATION_CONFLICT`; refetch.
- Ride in `EMERGENCY`: arriving, arrived, start and complete answer `409 INVALID_RIDE_STATUS`. No
  socket event announces the change, so refetch. See [emergency rides](shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).

## 5. Cancellation

- Customer/Driver: `POST /rides/:id/cancel` or `POST /driver/rides/:rideId/cancel`, with a reason.
- `202` with `pendingApproval: true`: an administrator has to agree first and the ride goes on. Reasons,
  fees, no-shows and refunds: [Cancellation & Refunds](../23-cancellation-and-refunds/README.md).
- Admin: `POST /admin/rides/:rideId/cancel`, only before the ride is under way. An `IN_PROGRESS` ride
  answers `403 RIDE_CANCELLATION_NOT_ALLOWED`; it ends only through
  [`POST /admin/rides/:rideId/terminate`](admin-panel-ride-oversight.md#4a-terminate-a-ride-in-progress-two-administrators)
  (`202`, then a second administrator approves).
- Completed -> `409 RIDE_ALREADY_COMPLETED`; a bad stage -> `403 RIDE_CANCELLATION_NOT_ALLOWED`.
- Duplicate cancellation returns the original cancelled ride; do not overwrite the shown reason.
- Promo is released; the assignment is closed; outstanding offers are withdrawn. A paid ride is
  [refunded automatically](customer-app-booking-and-fares.md#refunds) if the trip had not started.
- Customer/Driver responses omit `cancelledById` and `cancellationNote`; Admin responses keep them.
- Admin cancellation and its audit row are atomic: an audit failure rolls the cancellation back.

## 6. Recurring

| Error | Cause |
|---|---|
| `400` endDate not after startDate | Fix dates |
| `400` endDate not future | Fix dates |
| `404` profile missing | Refresh |
| `403` not owner | Hide action |
| `400` already inactive | Refresh |

## 7. Socket issues

- `join_ride` needs a ride id and access to that ride: its Customer, its assigned Driver, an Admin
  with `admin:ride:view`, its approved Operator, or a Fleet Manager of that Operator with
  `DRIVER_VIEW`.
- `driver_location_update` is Driver-only.
- `message` needs `join_ride` first.
- `ride_status_updated` is server-emitted; clients do not emit it.

## 8. UI state checklist

- Render the canonical status; map `ACCEPTED` to "Driver assigned".
- Do not derive the final fare; use `fareBreakdown`.
- Show the cancellation actor/reason and the payment state separately.
- Show `EMERGENCY` distinctly and hide cancel and trip actions while it lasts.
- After completion, refresh eligibility before the online toggle.
- Losing eligibility releases a ride that has not started (back to `SEARCHING`); only an
  `IN_PROGRESS` ride is finished by the same Driver, who then stays
  offline. Restoration never auto-onlines.
- Operator/Fleet responses are PII-masked; do not request hidden contact fields.
