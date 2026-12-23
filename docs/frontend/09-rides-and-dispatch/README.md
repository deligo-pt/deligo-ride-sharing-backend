# 09 - Rides and Dispatch

This folder covers fare estimates, customer booking, the canonical ride lifecycle, Driver
assignment/arrival/start/completion, cancellation, live location, ride sharing, recurring rides, and
Operator/Fleet/Admin oversight.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: booking and fares](customer-app-booking-and-fares.md) | Estimate, create (idempotent), track, cancel, share |
| [Customer app: recurring rides](customer-app-recurring-rides.md) | Recurring profiles |
| [Driver app: acceptance and trip status](driver-app-acceptance-and-trip-status.md) | Accept, arriving, arrived, start, complete, cancel |
| [Part 14: matching and dispatch](14-part-14-matching-and-dispatch.md) | Driver offers/availability, Admin dispatch sessions/retry/stop, Socket.IO `driver_offer`, errors |
| [Operator and Fleet Manager: ride monitoring](operator-and-fleet-manager-ride-monitoring.md) | Scoped, PII-masked ride lists and details |
| [Admin panel: ride oversight](admin-panel-ride-oversight.md) | Search, detail, history, cancel, reassign, metrics |
| [Shared: ride lifecycle and fares](shared-ride-lifecycle-and-fares.md) | Statuses, transitions, fares, idempotency |
| [Errors and troubleshooting](errors-and-troubleshooting.md) | Domain errors and UI handling |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/rides` | Customer - canonical creation |
| POST | `/api/v1/rides/request` | Customer - legacy alias of the same service |
| GET | `/api/v1/rides` | Customer, Driver, Admin |
| PATCH | `/api/v1/rides/location` | Driver |
| POST | `/api/v1/rides/search` | Customer |
| POST | `/api/v1/rides/estimate` | Customer |
| PATCH | `/api/v1/rides/:id/accept` | Driver (compatibility adapter to Part 14 offer accept) |
| GET | `/api/v1/driver/dispatch/offers` | Driver - own active offers |
| POST | `/api/v1/driver/dispatch/offers/:offerId/accept` | Driver - accept own offer |
| POST | `/api/v1/driver/dispatch/offers/:offerId/reject` | Driver - reject own offer |
| GET | `/api/v1/driver/dispatch/status` | Driver - own availability/status |
| PATCH | `/api/v1/driver/dispatch/availability` | Driver - update availability |
| GET | `/api/v1/admin/dispatch/sessions` | Admin / Super Admin |
| GET | `/api/v1/admin/dispatch/sessions/:sessionId` | Admin / Super Admin |
| GET | `/api/v1/admin/dispatch/rides/:rideId/attempts` | Admin / Super Admin |
| POST | `/api/v1/admin/dispatch/rides/:rideId/retry` | Admin / Super Admin (active SEARCHING only) |
| POST | `/api/v1/admin/dispatch/rides/:rideId/cancel` | Admin / Super Admin (stop dispatch only) |
| PATCH | `/api/v1/rides/:id/status` | Driver - legacy alias |
| POST | `/api/v1/rides/:id/cancel` | Customer, Driver |
| PATCH | `/api/v1/rides/:id/admin-cancel` | Admin - legacy alias |
| POST | `/api/v1/rides/:id/share` | Customer, Driver |
| GET | `/api/v1/rides/:id` | Customer, Driver, Admin |
| GET | `/api/v1/rides/:id/tracking` | Customer |
| GET | `/api/v1/driver/rides/current` | Driver |
| GET | `/api/v1/driver/rides/history` | Driver |
| POST | `/api/v1/driver/rides/:rideId/arriving` | Driver |
| POST | `/api/v1/driver/rides/:rideId/arrived` | Driver |
| POST | `/api/v1/driver/rides/:rideId/start` | Driver |
| POST | `/api/v1/driver/rides/:rideId/complete` | Driver |
| POST | `/api/v1/driver/rides/:rideId/cancel` | Driver |
| GET | `/api/v1/operator/rides` | TVDE Operator |
| GET | `/api/v1/operator/rides/:rideId` | TVDE Operator |
| GET | `/api/v1/fleet-manager/rides` | Fleet Manager (`DRIVER_VIEW`) |
| GET | `/api/v1/fleet-manager/rides/:rideId` | Fleet Manager (`DRIVER_VIEW`) |
| GET | `/api/v1/admin/rides` | Admin / Super Admin |
| GET | `/api/v1/admin/rides/metrics` | Admin / Super Admin |
| GET | `/api/v1/admin/rides/:rideId` | Admin / Super Admin |
| GET | `/api/v1/admin/rides/:rideId/history` | Admin / Super Admin |
| POST | `/api/v1/admin/rides/:rideId/cancel` | Admin / Super Admin |
| POST | `/api/v1/admin/rides/:rideId/reassign` | Admin / Super Admin |

## 3. Ride statuses

Canonical: `REQUESTED`, `SEARCHING`, `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`,
`IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND`, `EXPIRED`.

Legacy/support: `SCHEDULED` (future recurring ride), `ACCEPTED` (treat as `DRIVER_ASSIGNED`),
`EMERGENCY` (SOS overlay). Clients should render the canonical values and map `ACCEPTED` to
"Driver assigned" when it appears on old rides.

## 4. One active ride

- A Customer has at most one open ride: `REQUESTED`, `SEARCHING`, `DRIVER_ASSIGNED`,
  `DRIVER_ARRIVING`, `DRIVER_ARRIVED`, `IN_PROGRESS`, `EMERGENCY` (and legacy `ACCEPTED`).
  `SCHEDULED` does not count until dispatch.
- A Driver has at most one live ride in the active statuses.
- A duplicate creation is `409 DUPLICATE_RIDE_REQUEST` (or `409 RIDE_ALREADY_ASSIGNED`).

## 5. Roles

| Role | Can see |
|---|---|
| Customer | Own rides, own tracking snapshot, Driver name/rating/vehicle |
| Driver | Assigned rides, Customer name/rating |
| TVDE Operator | Their Operator's rides, PII-masked, coordinates rounded |
| Fleet Manager | Same, with `DRIVER_VIEW` |
| Admin / Super Admin | Platform-wide, contact details, history, metrics |

## 6. Important rules

- **Prepaid only.** Cash is refused, and a new ride stays `REQUESTED` until
  [it is paid](customer-app-booking-and-fares.md#pay-for-the-ride). Paid rides that never run are
  refunded automatically.
- Prefer `POST /api/v1/rides` and send an `Idempotency-Key`. Same key + same payload replays the
  ride even after the fare cache expires; same key + different payload is `409`.
- `estimatedFare` is optional on creation. If supplied it must match the cached estimate; if omitted
  the backend requests a fresh quote.
- Driver actions are the dedicated `/driver/rides/...` endpoints. The old `PATCH /rides/:id/status`
  still maps to the same lifecycle.
- Accepting an offer can never take over another Driver's active ride (`409 RIDE_ALREADY_ASSIGNED`).
- Arrival is checked against the pickup radius (default 200 m) and may fall back to the last recorded
  location.
- Final distance/duration/tolls/waiting are bounded and compared with the estimate
  (`400 RIDE_FINAL_TELEMETRY_INVALID` on outliers).
- Duplicate start is `409 RIDE_ALREADY_STARTED`; duplicate completion returns
  `alreadyCompleted: true`.
- A `COMPLETED` ride may still have a payment to capture; read the payment, not the ride status.
- Customer/Driver/Operator/Fleet ride responses omit internal `cancelledById` and
  `cancellationNote`; Admin responses keep them. An Operator/Fleet response sets `piiMasked: true`;
  do not expect customer e-mail/phone or exact coordinates.
- Live GPS history remains Part 15; `tracking` returns the last-known authorized location.
- Socket `join_ride` uses the same access rules as REST.

## 7. Dispatch eligibility (Part 10)

| Driver state | Discovery | Ride request sent | Accept |
|---|---|---|---|
| `ELIGIBLE` + online | yes | yes | yes |
| `NOT_ELIGIBLE` / `TEMPORARILY_BLOCKED` / `ELIGIBILITY_REVIEW` | no | no | `403 DRIVER_NOT_ELIGIBLE` |

Assignment additionally requires an active Operator association, an approved vehicle and an active
vehicle assignment. If the assigned Driver, Vehicle or Operator stops qualifying **before the trip
starts**, the ride returns to `SEARCHING` for another Driver. A ride already `IN_PROGRESS`
continues.
