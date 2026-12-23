# Shared: Ride Lifecycle, Idempotency and Fares

## 1. Status machine

```text
REQUESTED -> SEARCHING -> DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED
     |           |              |                  |                  |
     +-----------+--------------+------------------+------------------+--> CANCELLED
                 +--> NO_DRIVER_FOUND
                 +--> EXPIRED
```

`COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND` and `EXPIRED` are terminal.

A ride in `DRIVER_ASSIGNED`, `DRIVER_ARRIVING` or `DRIVER_ARRIVED` can go **back to `SEARCHING`**, for
example when its Driver, Vehicle or Operator stops qualifying. Clients must accept this backwards
move and drop the old Driver details.

Legacy/support values:

| Value | Client treatment |
|---|---|
| `SCHEDULED` | Future recurring ride, waiting for dispatch. |
| `ACCEPTED` | Same meaning as `DRIVER_ASSIGNED` (old rows). |
| `EMERGENCY` | An SOS is open on the ride. See [section 9](#9-emergency-rides-sos). |

## 2. What each canonical status means

| Status | Meaning | Typical next action |
|---|---|---|
| `REQUESTED` | Booked, waiting for payment. No Driver sees it. | Customer pays or cancels. |
| `SEARCHING` | Dispatch is looking for a Driver. | Wait or cancel. |
| `DRIVER_ASSIGNED` | A Driver is assigned. | Driver approaches; customer sees Driver/vehicle. |
| `DRIVER_ARRIVING` | Driver is travelling to pickup. | Wait. |
| `DRIVER_ARRIVED` | Driver is at pickup. | Driver starts the trip. |
| `IN_PROGRESS` | Trip started. | Wait for completion. |
| `COMPLETED` | Trip finished. | Show fare, receipt, rating. |
| `CANCELLED` | Cancelled. | Show reason/actor, refund state. |
| `NO_DRIVER_FOUND` | No eligible Driver. | Offer retry. |
| `EXPIRED` | Request expired. | Offer retry. |

## 3. Who may move the status

| Action | Actor | Endpoint |
|---|---|---|
| Start search | System/Admin | automatic after creation |
| Assign/Reassign | Dispatch/Admin | `PATCH /rides/:id/accept`, `POST /admin/rides/:rideId/reassign` |
| Driver approaching | Driver | `POST /driver/rides/:rideId/arriving` |
| Arrived | Driver | `POST /driver/rides/:rideId/arrived` |
| Start | Driver | `POST /driver/rides/:rideId/start` |
| Complete | Driver | `POST /driver/rides/:rideId/complete` |
| Cancel | Customer/Driver/Admin | `POST /rides/:id/cancel`, `/driver/rides/:rideId/cancel`, `/admin/rides/:rideId/cancel` |
| No Driver / Expire | System/Admin | worker/service |

The server rejects an invalid/unauthorized transition with `409 INVALID_RIDE_TRANSITION`,
`409 INVALID_RIDE_STATUS`, `403 RIDE_DRIVER_NOT_ASSIGNED` or `403 RIDE_ACCESS_DENIED`.

## 4. Idempotency

### Creation

Send `Idempotency-Key` (8-128 chars) and keep the exact JSON body:

- Same key + same payload: `201` with the original ride and `Idempotent-Replay: true`.
- Same key + different payload: `409 DUPLICATE_RIDE_REQUEST`.
- Replay is checked before the quote is resolved, so it works even after the five-minute fare-estimate
  cache expires.
- Records are retained 24 h (`RIDE_IDEMPOTENCY_RETENTION_HOURS`).

### Completion

A repeated `POST /driver/rides/:rideId/complete` returns `200` with
`{ ride, fareBreakdown, alreadyCompleted: true }`. It never duplicates history, events, payment or
earnings. Show the same completion screen again.

### Start

A repeated start is `409 RIDE_ALREADY_STARTED`. A repeated arrival succeeds without another
transition.

## 5. Final fare

`complete` returns the ride and a `fareBreakdown` snapshot:

```json
{
  "ride": {
    "status": "COMPLETED",
    "finalFare": "15.40",
    "finalFareBreakdown": { "...": "stored copy" },
    "ratingEligible": true
  },
  "fareBreakdown": {
    "vehicleType": "Sedan",
    "vehicleClass": "COMFORT",
    "distanceKm": 10,
    "estimatedDurationMinutes": 20,
    "baseFare": 2.5,
    "distanceFare": 8.5,
    "timeFare": 4,
    "subtotal": 15,
    "surgeAmount": 0,
    "zoneSurcharges": [],
    "zoneSurchargeTotal": 0,
    "serviceFee": 0.5,
    "taxAmount": 1.4,
    "promoCode": null,
    "discountAmount": 0,
    "grandTotal": 16.9
  },
  "alreadyCompleted": false
}
```

Before calculating the fare, the server rejects unreasonable final telemetry: distance must be > 0
and <= 1,000 km, duration > 0 and <= 1,440 minutes, and neither may exceed
`max(3x estimate, estimate + 10 km / 30 min)`. Tolls are capped at EUR 200 and waiting time at
180 minutes. A violation is `400 RIDE_FINAL_TELEMETRY_INVALID` and the ride stays `IN_PROGRESS`.

Currency is `EUR` unless the ride says otherwise. `finalFare` may be serialized as a decimal string;
parse with a decimal library or `Number()` for display only.

## 6. Payment

The platform is **prepaid only**. A ride moves from `REQUESTED` to `SEARCHING` only once its payment
is `AUTHORIZED` or `SUCCEEDED`, and a Driver cannot be assigned or start an unpaid ride
(`409 RIDE_PAYMENT_REQUIRED`).

`COMPLETED` still does not mean the payment is settled: an authorized card is captured after
completion. Poll the payment endpoint or listen for the notification; do not infer payment from
`ride.status`. Refunds of rides that never ran are
[automatic](customer-app-booking-and-fares.md#refunds).

## 7. Time line for the client

| Field | Meaning |
|---|---|
| `requestedAt` | Request created. |
| `searchStartedAt` | Driver search started. |
| `assignedAt` / `acceptedAt` | Driver assigned. |
| `driverArrivingAt` | Driver started approaching. |
| `arrivedAt` | Driver at pickup. |
| `startedAt` | Trip started. |
| `completedAt` | Trip completed. |
| `cancelledAt` | Cancellation time. |

## 8. Socket events

Join with `join_ride` after opening the ride screen. The server verifies access. Listen for
`ride_status_updated`, notification events and `live_location`. The room name is `ride_<rideId>`.
Who may join is listed in
[room permissions](../11-safety-and-support/shared-realtime-events.md#2-rooms-and-permissions).

## 9. Emergency rides (SOS)

`EMERGENCY` is never set directly. A ride enters it only when a participant (Customer or assigned
Driver) sends [`POST /api/v1/safety/sos`](../11-safety-and-support/shared-sos-and-emergency-contacts.md#2-sos)
with the `rideId`.

| Ride status when the SOS is sent | Result |
|---|---|
| `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`, `IN_PROGRESS` (or legacy `ACCEPTED`) | Ride becomes `EMERGENCY`; the response has `rideStatusUpdated: true` |
| Any other status | The alert is recorded and the ride is unchanged (`rideStatusUpdated: false`) |

**Entering `EMERGENCY` sends no `ride_status_updated` event** (only `sos_alert` to the security
desk). Re-read the ride after your own SOS, after any refused ride action and on resume. The other
participant learns about it only by reading the ride.

While the ride is in `EMERGENCY`:

| Action | Answer |
|---|---|
| Customer or Driver cancel | `403 RIDE_CANCELLATION_NOT_ALLOWED` |
| Driver arriving, arrived, start, complete | `409 INVALID_RIDE_STATUS` |
| Admin reassign | `409` |
| Admin cancel | Allowed only if the trip never started (`startedAt` is null), otherwise `403 RIDE_CANCELLATION_NOT_ALLOWED` |
| Admin terminate | Allowed (two administrators) |

**How it ends.** An Admin closes the alert with `PATCH /api/v1/safety/sos/:id/resolve`. When the last
open alert on the ride is closed, the ride returns to the status it had before and
`ride_status_updated` is emitted with `updatedBy: "ADMIN"` (a background sweep does the same with
`"SYSTEM"` if a ride was left behind). Clients then show the normal actions for that status again.
The Driver's current-ride endpoint keeps returning the ride while it is in `EMERGENCY`.
