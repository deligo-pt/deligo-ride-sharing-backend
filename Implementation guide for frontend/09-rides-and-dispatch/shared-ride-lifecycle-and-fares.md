# Shared: Ride Lifecycle and Fares

## 1. Status machine

```text
SCHEDULED -> REQUESTED -> ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED
     |            |            |              |               |
     +------------+------------+--------------+---------------+--> CANCELLED
ACCEPTED / DRIVER_ARRIVED / IN_PROGRESS --> EMERGENCY
EMERGENCY -> COMPLETED / CANCELLED
```

`COMPLETED` and `CANCELLED` are terminal.

## 2. What each status means

| Status | Meaning |
|---|---|
| `SCHEDULED` | Future ride; dispatch starts 30 minutes before pickup |
| `REQUESTED` | Looking for a Driver |
| `ACCEPTED` | Driver assigned, en route |
| `DRIVER_ARRIVED` | At pickup |
| `IN_PROGRESS` | Trip started |
| `COMPLETED` | Finished; final fare/receipt |
| `CANCELLED` | Cancelled by customer/Driver/Admin |
| `EMERGENCY` | SOS escalated the ride |

## 3. Driver status route

Only `DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`. The endpoint validates the transition:
`ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`. It rejects a skipped/repeated status.

## 4. Cancellation

- Customer or assigned Driver via `POST /rides/:id/cancel`.
- Admin via `PATCH /rides/:id/admin-cancel`.
- Not allowed from `COMPLETED`/`CANCELLED`.
- A promo redemption is released.
- Driver is switched online only if eligible and was online before the ride.

## 5. Fare breakdown

```json
{
  "vehicleType": "Sedan",
  "vehicleClass": "COMFORT",
  "distanceKm": 3.42,
  "estimatedDurationMinutes": 14,
  "surgeMultiplier": 1,
  "baseFare": 2.5,
  "distanceFare": 3.42,
  "timeFare": 2.8,
  "subtotal": 8.72,
  "surgeAmount": 0,
  "serviceFee": 0.5,
  "taxAmount": 1.06,
  "zoneSurcharges": [],
  "zoneSurchargeTotal": 0,
  "promoCode": null,
  "discountAmount": 0,
  "grandTotal": 9.78
}
```

The server owns the calculation. The client displays it and sends back `grandTotal` as
`estimatedFare` in `POST /request`. A mismatch is `400 ESTIMATED_FARE_MISMATCH`.

## 6. Scheduled rides

- `scheduledAt` must be at least 30 minutes future.
- The ride starts `SCHEDULED`.
- A job dispatches it 30 minutes before pickup.
- If the customer still has another open ride, dispatch retries and may cancel after the grace
  window.
- The scheduled worker only performs a guarded `SCHEDULED -> REQUESTED` update.

## 7. Active ride uniqueness

- Customer: one open `REQUESTED`/`ACCEPTED`/`DRIVER_ARRIVED`/`IN_PROGRESS`/`EMERGENCY` ride.
- Driver: one active `ACCEPTED`/`DRIVER_ARRIVED`/`IN_PROGRESS`/`EMERGENCY` ride.
- `SCHEDULED` does not count until dispatched.
- Duplicate creates are `409`.

## 8. Ride object

Ride responses include:

`id`, `status`, `vehicleClass`, `vehicleType`, pickup/dropoff address+coordinates, `estimatedFare`,
`finalFare`, `estimatedDistance`, `estimatedDuration`, `distanceKm`, `durationMinutes`, `scheduledAt`,
`requestedAt`, `acceptedAt`, `arrivedAt`, `startedAt`, `completedAt`, `cancelledAt`,
`cancellationReason`, `createdAt`, `updatedAt`, plus role-specific participant summaries.

Detail adds `stops[]`: `id`, `address`, `lat`, `lng`, `sequence`, `status`.

## 9. Recurring rides

- Profile stores vehicle type, pickup/dropoff, coordinates, days 1–7, `HH:MM`, start/end.
- Evaluation creates a `SCHEDULED` ride and queues it.
- Duplicate occurrence is skipped.
- `DELETE /rides/recurring/:id` deactivates.
- Admin can trigger evaluation manually.

## 10. UI rules

- Use `grandTotal` from the latest estimate; do not calculate.
- Disable booking while a request is in flight.
- Subscribe to `ride_status_updated` and refetch `GET /rides/:id`.
- Show `EMERGENCY` and SOS status distinctly.
- For completed rides, show the fare breakdown and receipt.
- `dispatchedDriverIds` may be empty even when Drivers are nearby; show the normal "looking for a
  driver" state, not an eligibility error (the customer never sees Driver eligibility).
- An eligibility change on the Driver's side never cancels an active ride.
