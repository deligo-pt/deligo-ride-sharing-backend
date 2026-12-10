# 09 — Rides and Dispatch

This folder covers customer fare estimates and booking, Driver acceptance and trip status, live
location, cancellation, ride sharing, recurring rides and Admin oversight.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: booking and fares](customer-app-booking-and-fares.md) | Estimate, request, schedule, cancel, share |
| [Customer app: recurring rides](customer-app-recurring-rides.md) | Recurring profiles |
| [Driver app: acceptance and trip status](driver-app-acceptance-and-trip-status.md) | Search, location, accept, status |
| [Admin panel: ride oversight](admin-panel-ride-oversight.md) | List, detail, admin cancel, recurring evaluation |
| [Shared: ride lifecycle and fares](shared-ride-lifecycle-and-fares.md) | Statuses, transitions and fare object |
| [Errors and troubleshooting](errors-and-troubleshooting.md) | Domain errors and UI handling |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/rides` | Customer, Driver, Admin |
| PATCH | `/api/v1/rides/location` | Driver |
| POST | `/api/v1/rides/search` | Customer |
| POST | `/api/v1/rides/estimate` | Customer |
| POST | `/api/v1/rides/request` | Customer |
| POST | `/api/v1/rides/recurring` | Customer |
| GET | `/api/v1/rides/recurring` | Customer |
| POST | `/api/v1/rides/recurring/evaluate` | Admin |
| DELETE | `/api/v1/rides/recurring/:id` | Customer |
| PATCH | `/api/v1/rides/:id/accept` | Driver |
| PATCH | `/api/v1/rides/:id/status` | Driver |
| POST | `/api/v1/rides/:id/cancel` | Customer, Driver |
| PATCH | `/api/v1/rides/:id/admin-cancel` | Admin |
| POST | `/api/v1/rides/:id/share` | Customer, Driver |
| GET | `/api/v1/rides/:id` | Customer, Driver, Admin |

## 3. Ride statuses

`SCHEDULED`, `REQUESTED`, `ACCEPTED`, `DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`,
`EMERGENCY`.

Driver status updates allowed through the Driver route: `DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`.
Cancellation is a separate endpoint. `EMERGENCY` is set by SOS, not by the Driver status route.

## 4. One active ride

- A customer has at most one open ride: `REQUESTED`, `ACCEPTED`, `DRIVER_ARRIVED`, `IN_PROGRESS`,
  `EMERGENCY`. `SCHEDULED` does not count until dispatch.
- A Driver has at most one active ride in the same statuses.
- Duplicate requests are `409 CONFLICT`.

## 5. Roles

| Role | Can see |
|---|---|
| Customer | Own rides, own customer profile/driver summary |
| Driver | Assigned rides, customer name/rating |
| Admin | All rides with user contact details |

## 6. Important rules

- `estimatedFare` in `POST /request` must match the latest cached estimate within a small tolerance.
- `PATCH /rides/:id/accept` runs the authoritative eligibility check. A Driver who is not eligible is
  refused.
- Going online/offline is a profile action, not a ride action.
- A completed ride creates a receipt and increments ride counts.
- A cancelled ride releases a promo redemption.
- A Driver on an active ride is not available for another.
- `share` creates a 24-hour tracking token/URL; it is not the same as the socket location stream.

## 7. Dispatch eligibility (Part 10)

Dispatch is gated by the centralized eligibility verdict on every path. The client contract:

| Driver state | Discovery | Ride request sent | Accept |
|---|---|---|---|
| `ELIGIBLE` + online | ✅ | ✅ | ✅ |
| `NOT_ELIGIBLE` / `TEMPORARILY_BLOCKED` / `ELIGIBILITY_REVIEW` | ❌ | ❌ | `403 DRIVER_NOT_ELIGIBLE` |

- `data.dispatchedDriverIds` in the request response lists only Drivers who passed the final live
  check; it can be empty even when Drivers appear nearby.
- A candidate who becomes ineligible after discovery is skipped and dispatch continues; the customer
  still sees the normal "looking for a driver" state.
- An eligibility change never cancels an active ride; the Driver finishes it and then stays offline.
- Restoration never auto-onlines the Driver.

The full rules are in
[08 — Driver eligibility management: shared dispatch integration](../08-driver-eligibility-management/shared-dispatch-integration.md).
