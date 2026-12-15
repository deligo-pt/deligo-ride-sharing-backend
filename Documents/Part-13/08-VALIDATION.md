# Part 13 - Validation

## 1. Creation

| Rule | Failure |
|---|---|
| Authenticated user exists, has a `CustomerProfile` | `404` customer profile |
| Account is `ACTIVE`, not deleted, role `CUSTOMER` | `403` |
| `pickup` and `destination` are present with address + lat/lng | `422 VALIDATION_ERROR` |
| lat in `[-90, 90]`, lng in `[-180, 180]` | `422` |
| pickup and destination differ by at least 50 m | `400 INVALID_DESTINATION` |
| `passengerCount` integer `1..8` | `422` |
| passenger count <= category capacity | `422 RIDE_INVALID_PASSENGER_COUNT` |
| `vehicleType` or `vehicleCategory` supported | `422` |
| service area allowed/covered (when enforced) | `400 RIDE_SERVICE_AREA_UNAVAILABLE` |
| payment method/reference and wallet readiness | `400 PAYMENT_METHOD_REQUIRED` / `409 PAYMENT_NOT_READY` |
| `estimatedFare` matches the cached quote and zone surcharges | `400 ESTIMATED_FARE_MISMATCH` |
| promo matches the quote and has not been used | `400` promo error |
| `scheduledPickupAt` at least 30 minutes ahead | `422` |
| no duplicate activation of a customer's active ride | `409 DUPLICATE_RIDE_REQUEST` |

## 2. Idempotency

- Key length `8..128` when supplied.
- The record is checked before any quote/estimate is resolved, so replay does not depend on the Redis
  fare cache.
- Same key + same payload -> replay the existing ride.
- Same key + different payload -> `409 DUPLICATE_RIDE_REQUEST`.
- Expired record -> ignored/swept and the request proceeds.
- A concurrent duplicate is serialised by a Postgres advisory lock and the unique pair index.

## 3. Lifecycle

- The target must be in the transition matrix for the current status.
- The actor role must be allowed for the action.
- Terminal statuses cannot be reopened except by an explicit Admin correction.
- `version` and `status` must match the read state; otherwise `RIDE_OPERATION_CONFLICT`.
- Every successful change writes exactly one history row.

## 4. Assignment

- Driver account active, role `DRIVER`, profile not deleted.
- Centralized eligibility `ELIGIBLE` for the ride's vehicle type.
- `ACTIVE` Operator association; Operator `APPROVED` with licence and unexpired licence.
- `ACTIVE` vehicle assignment; Vehicle `APPROVED`, same Operator, matching type and sufficient capacity.
- Driver online for accept/reassignment and not on another live ride.
- Dispatch offered the ride and the `RideOffer.status` is `ACTIVE` for an offer acceptance.
- A different Driver's accept is rejected with `409 RIDE_ALREADY_ASSIGNED`; only an authorised
  Admin/Dispatch reassignment can replace an active assignment.
- At most one live assignment per ride and one `ACTIVE` assignment per Driver.

## 5. Driver operations

- Assigned Driver only.
- `arriving`: `DRIVER_ASSIGNED`/`ACCEPTED` (duplicate arriving is a no-op).
- `arrived`: `DRIVER_ASSIGNED`/`ACCEPTED`/`DRIVER_ARRIVING` (duplicate arrived is a no-op).
- `start`: `DRIVER_ARRIVED` only; repeated start -> `RIDE_ALREADY_STARTED`.
- `complete`: `IN_PROGRESS` only; repeated completion is idempotent.
- Location body: both `lat` and `lng` or neither. For `arrived`, the point (or last recorded location)
  must be within `RIDE_DRIVER_ARRIVAL_RADIUS_KM`; missing/unverifiable -> `RIDE_ARRIVAL_LOCATION_REQUIRED`,
  invalid -> `RIDE_ARRIVAL_LOCATION_INVALID`, outside radius -> `RIDE_DRIVER_NOT_AT_PICKUP`.
- `complete` final values: finite, positive, distance <= 1,000 km, duration <= 1,440 min, not above
  `max(3x estimate, estimate + 10 km / 30 min)`, tolls <= EUR 200, waiting <= 180 min; otherwise
  `RIDE_FINAL_TELEMETRY_INVALID` and no completion is written.

## 6. Cancellation

- Customer owns the ride; stage in the customer list (plus the IN_PROGRESS flag).
- Driver is the assigned Driver; stage in the driver list.
- Admin has an Admin role; stage non-terminal; IN_PROGRESS requires `exceptional: true` and a
  non-empty `exceptionalApprovalReference`.
- A completed ride cannot be cancelled.
- A repeated cancellation returns the existing cancelled ride without overwriting the record.
- All `ACTIVE` offers are withdrawn in the cancellation transaction; an offer from a cancelled ride
  cannot be accepted.
- Admin cancellation writes its `AuditLog` in the same transaction; an audit failure rolls it back.
- Customer/Driver responses omit `cancelledById` and `cancellationNote`; Admin responses keep them.

## 7. Read access

- Customer: `customerProfile.userId` = caller.
- Driver: `driverProfile.userId` = caller.
- Operator: `Ride.operatorId` = caller's Operator, or null snapshot + association.
- Fleet Manager: active membership + `DRIVER_VIEW`.
- Admin/Super Admin: platform-wide.
- Query limits: `page >= 1`, `1 <= limit <= 100`, ISO dates.
