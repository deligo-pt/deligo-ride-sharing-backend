# Part 14 - Validation

## 1. Request validation

| Endpoint | Rule | Failure |
|---|---|---|
| Driver offer accept/reject | `offerId` valid UUID | `422 VALIDATION_ERROR` |
| Driver reject | optional `rejectionReason` max 500 chars (`reason` alias normalized) | `422` |
| Driver availability | `isAvailable` boolean required | `422` |
| Admin session details | `sessionId` valid UUID | `422` |
| Admin attempts/retry/cancel | `rideId` valid UUID | `422` |
| Admin sessions query | `page >= 1`, `limit 1..100`, optional `status` enum / `rideId` UUID | `422` |
| Admin retry/cancel body | optional `reason` 1..500 chars | `422` |

## 2. State/invariant validation

- Only an own, `SENT`, unexpired offer may be accepted.
- Only a Ride in `SEARCHING`/legacy `REQUESTED` may be accepted for normal assignment; assigned to
  another Driver gives `RIDE_ALREADY_ASSIGNED`; cancelled/terminal/`IN_PROGRESS` gives
  `INVALID_RIDE_STATUS`.
- Assignment revalidates authoritative eligibility, account status, active association/approved
  Operator/licence, active approved Vehicle assignment, vehicle type/category/capacity,
  availability and no conflicting active Ride inside Part 13's transaction.
- A Driver with an active Ride or live offer is excluded from discovery and cannot be offered/take
  another incompatible offer.
- Admin retry is allowed only for Ride status `SEARCHING` with no active session; terminal Rides are
  never reopened.
- Admin stop dispatch cancels the active dispatch session/offers only, not the Ride status.
- Reassignment is only allowed before pickup (`DRIVER_ASSIGNED`/`DRIVER_ARRIVING`/`DRIVER_ARRIVED`);
  `IN_PROGRESS` is always rejected.
- Duplicate reject/accept/stop calls are idempotent; incompatible repeat responses return 409.
- Delivery/offer/session transitions use previous-status guarded updates; expired offers cannot be
  accepted and late accepts cannot mutate the Ride.

## 3. Security validation

- Driver identity derived from JWT/session; offer ownership checked on every Driver action.
- Admin endpoints require `ADMIN`/`SUPER_ADMIN`.
- Socket.IO handshake token/session/account verified; dispatch room is server-derived.
- Offer payloads omit Customer contact/identity/instructions; logs omit PII/exact coordinates.
- Input length/range limits apply to rejection reason/availability/query params.
