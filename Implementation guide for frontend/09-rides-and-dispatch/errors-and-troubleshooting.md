# Rides: Errors and Troubleshooting

## 1. Common errors

| Status | `code` | Cause | UI |
|---|---|---|---|
| `400` | `BAD_REQUEST` | Invalid transition, already completed/cancelled, bad body | Reload ride |
| `400` | `ESTIMATED_FARE_MISMATCH` | Fare/promo/surcharges changed since estimate | Request a new estimate |
| `401` | `UNAUTHORIZED` | Token expired/revoked | Refresh/sign in |
| `403` | `FORBIDDEN` | Not a participant/assigned Driver | Hide action |
| `403` | `DRIVER_NOT_ELIGIBLE` | Driver eligibility failed | Show reason screen |
| `404` | `NOT_FOUND` | Ride/profile missing | Reload |
| `409` | `CONFLICT` | Active ride or concurrent change | Reload list |
| `422` | `VALIDATION_ERROR` | Bad coordinates/status/reason | Map fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Ride request limit | Wait |

## 2. Booking

### "Estimated fare does not match the latest estimate"

The client must use `grandTotal` from the most recent estimate and send the same `vehicleType` and
`promoCode`. Request a new estimate.

### "You already have an active ride"

The customer already has `REQUESTED`/`ACCEPTED`/`DRIVER_ARRIVED`/`IN_PROGRESS`/`EMERGENCY`. Show it.

### Scheduled ride not dispatching

Dispatch starts 30 minutes before `scheduledAt`. The ride may be retried if the customer is busy; it
can be cancelled after the grace window.

## 3. Driver acceptance

### `DRIVER_NOT_ELIGIBLE`

Re-run `GET /api/v1/drivers/me/eligibility`. Common causes: association, vehicle, documents, Operator
licence, active ride.

### "You are not available to accept rides"

The Driver is offline or already on a ride. Go online after eligibility passes.

### "Ride is no longer available"

Another Driver accepted or the customer cancelled. Refresh.

## 4. Trip status

### Invalid transition

Only `ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`. Do not skip or repeat.

### Concurrent change

`409 CONFLICT`; refetch and show current state.

## 5. Cancellation

- Customer/Driver: `POST /rides/:id/cancel` with a reason.
- Admin: `PATCH /rides/:id/admin-cancel` with a reason 5–500.
- Completed/cancelled -> `400`/`409`.
- Promo is released.

## 6. Recurring

| Error | Cause |
|---|---|
| `400` endDate not after startDate | Fix dates |
| `400` endDate not future | Fix dates |
| `404` profile missing | Refresh |
| `403` not owner | Hide action |
| `400` already inactive | Refresh |

## 7. Socket issues

- `join_ride` needs a ride id and participant/admin role.
- `driver_location_update` is Driver-only.
- `message` needs `join_ride` first.
- `ride_status_updated` is emitted by the server; clients do not emit it.

## 8. UI state checklist

- Show the ride status and timestamp.
- Do not derive the final fare.
- Show the cancellation reason.
- Show `EMERGENCY` distinctly.
- After completion, refresh eligibility before the online toggle.
- An eligibility restriction never cancels an active ride; the Driver finishes it and then stays
  offline. Restoration never auto-onlines.
