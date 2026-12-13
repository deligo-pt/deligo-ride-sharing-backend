# Rides: Errors and Troubleshooting

## 1. Common errors

| Status | `code` | Cause | UI |
|---|---|---|---|
| `400` | `INVALID_PICKUP_LOCATION` / `INVALID_DESTINATION` | Bad or identical/too-close points | Fix on the map |
| `400` | `ESTIMATED_FARE_MISMATCH` | Quote/promo/surcharges changed | Request a new estimate |
| `400` | `PAYMENT_METHOD_REQUIRED` | Payment policy requires a method | Open payment selector |
| `400` | `RIDE_SERVICE_AREA_UNAVAILABLE` | Pickup/service area not served | Explain and disable booking |
| `401` | `UNAUTHORIZED` | Token expired/revoked | Refresh/sign in |
| `403` | `FORBIDDEN` | Role route | Hide action |
| `403` | `DRIVER_NOT_ELIGIBLE` | Eligibility/association/vehicle/licence refused | Show reasons from `errorSources` |
| `403` | `RIDE_ACCESS_DENIED` / `RIDE_DRIVER_NOT_ASSIGNED` | Not the owner/assigned Driver/Operator | Hide action |
| `403` | `RIDE_CANCELLATION_NOT_ALLOWED` | Stage/actor/exceptional rule | Hide cancel or explain |
| `404` | `RIDE_NOT_FOUND` | Ride missing/not visible | Reload |
| `409` | `DUPLICATE_RIDE_REQUEST` | Active ride or idempotency key reuse | Show existing ride / new key |
| `409` | `RIDE_ALREADY_STARTED` | Duplicate start | Show trip |
| `409` | `RIDE_ALREADY_COMPLETED` | Cancel after completion | Show completed ride |
| `409` | `RIDE_ALREADY_ASSIGNED` / `DRIVER_NOT_AVAILABLE` | Another Driver won / offline-busy | Refresh |
| `409` | `INVALID_RIDE_STATUS` / `INVALID_RIDE_TRANSITION` | Operation not valid now | Refresh and recalc actions |
| `409` | `RIDE_OPERATION_CONFLICT` | Concurrent change | Refresh, retry idempotently |
| `409` | `PAYMENT_NOT_READY` | Wallet balance/currency | Top up or change method |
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
with the same key is a `409`. Generate a new UUID when the user edits the request.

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

Another Driver won the race. Refresh and move on.

## 4. Trip actions

Allowed path: `DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`.
Direct arrival from `DRIVER_ASSIGNED` is accepted. Do not skip start.

- Duplicate start: `409 RIDE_ALREADY_STARTED`; show the in-progress trip.
- Duplicate completion: `200` with `alreadyCompleted: true`; show the completion screen.
- Concurrent change: `409 RIDE_OPERATION_CONFLICT`; refetch.

## 5. Cancellation

- Customer/Driver: `POST /rides/:id/cancel` or `POST /driver/rides/:rideId/cancel`, with a reason.
- Admin: `POST /admin/rides/:rideId/cancel`; `IN_PROGRESS` needs `exceptional` + approval reference.
- Completed -> `409 RIDE_ALREADY_COMPLETED`; a bad stage -> `403 RIDE_CANCELLATION_NOT_ALLOWED`.
- Duplicate cancellation returns the original cancelled ride; do not overwrite the shown reason.
- Promo is released; the assignment is closed; refund processing is separate.

## 6. Recurring

| Error | Cause |
|---|---|
| `400` endDate not after startDate | Fix dates |
| `400` endDate not future | Fix dates |
| `404` profile missing | Refresh |
| `403` not owner | Hide action |
| `400` already inactive | Refresh |

## 7. Socket issues

- `join_ride` needs a ride id and participant/admin/Operator access.
- Fleet Managers also need `DRIVER_VIEW`.
- `driver_location_update` is Driver-only.
- `message` needs `join_ride` first.
- `ride_status_updated` is server-emitted; clients do not emit it.

## 8. UI state checklist

- Render the canonical status; map `ACCEPTED` to "Driver assigned".
- Do not derive the final fare; use `fareBreakdown`.
- Show the cancellation actor/reason and the payment state separately.
- Show `EMERGENCY` distinctly.
- After completion, refresh eligibility before the online toggle.
- An eligibility restriction never cancels an active ride; the Driver finishes it and then stays
  offline. Restoration never auto-onlines.
- Operator/Fleet responses are PII-masked; do not request hidden contact fields.
