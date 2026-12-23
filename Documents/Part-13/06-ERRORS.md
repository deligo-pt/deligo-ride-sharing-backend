# Part 13 - Errors

All errors use the shared envelope. Branch on `code`, not `message`.

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Destination is invalid.",
  "code": "INVALID_DESTINATION",
  "errorSources": [{ "path": "destination", "message": "Pickup and destination are too close." }]
}
```

## 1. Standard Part 13 codes

| Code | HTTP | When |
|---|---|---|
| `RIDE_NOT_FOUND` | 404 | Ride does not exist. |
| `INVALID_RIDE_STATUS` | 409 | Operation is not allowed in the current status. |
| `RIDE_ALREADY_ASSIGNED` | 409 | The ride already has a live assignment. Offer acceptance cannot replace it; only an authorised Admin/Dispatch reassignment can. |
| `DRIVER_NOT_ELIGIBLE` | 403 | Centralized eligibility refused the Driver (reasons in `errorSources`). |
| `DRIVER_NOT_AVAILABLE` | 409 | Driver offline, busy or already on another ride. |
| `INVALID_PICKUP_LOCATION` | 400 | Pickup coordinates out of range or pickup address invalid. |
| `INVALID_DESTINATION` | 400 | Destination coordinates out of range, address invalid, or too close to pickup. |
| `RIDE_CANCELLATION_NOT_ALLOWED` | 403 | Stage/actor/exceptional approval does not permit cancellation. |
| `RIDE_ALREADY_COMPLETED` | 409 | Completion or cancellation of a completed ride. |
| `RIDE_ACCESS_DENIED` | 403 | Resource belongs to another Customer/Driver/Operator. |
| `RIDE_ALREADY_STARTED` | 409 | Duplicate start. |
| `RIDE_ASSIGNMENT_FAILED` | 409 | A generic/unexpected assignment failure occurred (known eligibility/availability/race failures keep their own codes). |
| `DUPLICATE_RIDE_REQUEST` | 409 | Idempotency key reuse with another payload, or an active ride. |
| `INVALID_RIDE_TRANSITION` | 409 | Transition matrix/terminal protection rejected the target. |
| `RIDE_OPERATION_CONFLICT` | 409 | Optimistic-concurrency race; refresh and retry. |
| `RIDE_SERVICE_UNAVAILABLE` | 503 | Pricing, routing or another required dependency is unavailable. |

## 2. Additive, narrower codes

| Code | HTTP | When |
|---|---|---|
| `RIDE_INVALID_PASSENGER_COUNT` | 400 | Vehicle capacity exceeded at assignment time. |
| `RIDE_UNSUPPORTED_VEHICLE_CATEGORY` | 400 | Unsupported category/type. |
| `RIDE_SERVICE_AREA_UNAVAILABLE` | 400 | Pickup or requested service area is not served. |
| `RIDE_CASH_NOT_SUPPORTED` | 422 | A ride was requested with `paymentMethod: CASH`. |
| `RIDE_PAYMENT_REQUIRED` | 409 | Assignment or start of a ride that is not paid. |
| `PAYMENT_METHOD_REQUIRED` | 400 | Payment method/reference required but missing. |
| `PAYMENT_NOT_READY` | 409 | Wallet balance/currency cannot cover the estimate. |
| `RIDE_DRIVER_NOT_ASSIGNED` | 403 | Driver is not the ride's assigned Driver. |
| `RIDE_IDEMPOTENCY_KEY_REQUIRED` | 400 | Reserved for deployments that make the key mandatory. |
| `RIDE_FINAL_TELEMETRY_INVALID` | 400 | Final distance/duration/tolls/waiting input is negative, over the hard cap, or an unreasonable deviation from the original estimate. No fare or completion is written. |
| `RIDE_ARRIVAL_LOCATION_REQUIRED` | 400 | Arrival was submitted without coordinates and the Driver has no last recorded location to fall back to. |
| `RIDE_ARRIVAL_LOCATION_INVALID` | 400 | Arrival coordinates are non-finite or outside valid latitude/longitude ranges. |
| `RIDE_DRIVER_NOT_AT_PICKUP` | 400 | Arrival is outside the configurable pickup radius (`RIDE_DRIVER_ARRIVAL_RADIUS_KM`, default 200 m). `errorSources` contains `distanceKm` and `radiusKm`. |

## 3. Examples

Duplicate key with a different payload:

```json
{
  "success": false,
  "statusCode": 409,
  "message": "This idempotency key was already used with a different request payload.",
  "code": "DUPLICATE_RIDE_REQUEST"
}
```

Ineligible Driver (structured reasons):

```json
{
  "success": false,
  "statusCode": 403,
  "message": "You are not eligible to take rides right now.",
  "code": "DRIVER_NOT_ELIGIBLE",
  "errorSources": [
    { "path": "OPERATOR_LICENCE_EXPIRED", "message": "The Operator licence has expired." }
  ]
}
```

## 4. What is never exposed

No stack traces in production, no SQL/provider details, no raw location history, no payment
credentials and no another user's private data. `RIDE_OPERATION_CONFLICT` is deliberately generic:
the client should refresh the ride and re-evaluate the available action.

Customer, Driver, Operator and Fleet Manager ride projections exclude `cancelledById` and
`cancellationNote`. Those internal cancellation/audit details are selected only by the Admin
projection; `cancellationReason`, `cancelledByRole`, `cancelledAt` and the optional
`cancellationFeeReference` remain in the public contract.
