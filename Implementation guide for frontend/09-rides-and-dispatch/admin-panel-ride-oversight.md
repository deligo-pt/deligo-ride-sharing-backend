# Admin Panel: Ride Oversight

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. List/search rides

### `GET /api/v1/admin/rides`

Query: `page?`, `limit?` (max 100), `status?`, `rideReference?`, `customerId?`, `driverId?`,
`operatorId?`, `fromDate?`, `toDate?` (ISO), `search?` (reference or address), `userId?` (customer
or Driver user id).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Rides retrieved successfully",
  "data": { "rides": [] },
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPage": 1 }
}
```

Admin rides include customer/Driver contact summaries, cancellation fields and status history is
available separately.

## 2. Detail and history

### `GET /api/v1/admin/rides/:rideId`

`200` returns `data.ride` with stops ordered by sequence and full contact details.

### `GET /api/v1/admin/rides/:rideId/history`

```json
{
  "data": {
    "history": [
      {
        "previousStatus": "REQUESTED",
        "newStatus": "SEARCHING",
        "actorId": null,
        "actorRole": null,
        "actionSource": "SYSTEM",
        "action": "START_SEARCH",
        "reason": "Ride created; driver search started",
        "metadata": {},
        "createdAt": "2026-12-12T10:00:00.000Z"
      }
    ]
  }
}
```

The history is append-only; show it as a timeline.

## 3. Metrics

### `GET /api/v1/admin/rides/metrics`

```json
{
  "data": {
    "created": 120,
    "searching": 3,
    "assigned": 40,
    "started": 38,
    "completed": 35,
    "cancelled": 5,
    "noDriverFound": 1,
    "expired": 1,
    "transitionConflicts": 2,
    "assignmentFailures": 4,
    "downstreamFailures": 0,
    "searchingNow": 2,
    "activeNow": 6
  }
}
```

Counters are process-local since boot; `searchingNow`/`activeNow` come from the database.

## 4. Cancel

### `POST /api/v1/admin/rides/:rideId/cancel`

Normal cancellation:

```json
{
  "reason": "Customer requested cancellation via support",
  "note": "Optional detail",
  "cancellationFeeReference": "FEE-123"
}
```

Exceptional cancellation of an `IN_PROGRESS` ride:

```json
{
  "reason": "Safety incident reported",
  "exceptional": true,
  "exceptionalApprovalReference": "CASE-2026-001",
  "note": "Approved by operations"
}
```

Rules:

- `reason` 5-500 chars.
- Not allowed for `COMPLETED` (`409 RIDE_ALREADY_COMPLETED`) or `CANCELLED` (idempotent return).
- `IN_PROGRESS` requires `exceptional: true` **and** `exceptionalApprovalReference`.
- Stores `cancelledById`, `cancelledByRole: "ADMIN"`, reason/note/fee reference. The note and actor id
  stay Admin-only and are not present in Customer/Driver ride projections.
- Closes the active assignment, releases promo, withdraws every outstanding offer, resumes the Driver
  if eligible.
- Emits `RIDE_CANCELLED` with `refundRequested`, `stoppedDispatch`, `withdrawnOfferCount` and
  `withdrawnOfferDriverProfileIds`.
- Writes the `AuditLog` row (`RIDE_CANCELLED`) in the same transaction as the cancellation; if the
  audit insert fails the cancellation rolls back.
- Notifies the customer, assigned Driver and Drivers who still had an offer.
- The legacy `PATCH /api/v1/rides/:id/admin-cancel` is still accepted.

## 5. Reassign

### `POST /api/v1/admin/rides/:rideId/reassign`

```json
{ "driverId": "<DriverProfile id>", "reason": "Operational reassignment" }
```

The new Driver must be eligible, associated, approved, online, in an approved Vehicle of the right
type/capacity, and free. The previous assignment becomes `REASSIGNED`, a new `ACTIVE` assignment is
linked via `previousAssignmentId`, the previous Driver is notified and an `AuditLog`
(`RIDE_REASSIGNED`) is written.

`200` returns `{ ride, reassigned }`. A duplicate assignment for the same Driver is a no-op.

## 6. Recurring evaluation

### `POST /api/v1/rides/recurring/evaluate`

Admin only; manual trigger for the recurring engine.

## 7. Live operations

| Event | Where |
|---|---|
| `ride_status_updated` | Socket.IO `ride_<id>` room |
| `sos_alert` | Socket.IO `admin_security_desk` |
| `notification` | Socket.IO user room |
| `live_location` | Socket.IO `ride_<id>` room |

Use Socket.IO for live operations and the admin detail/history endpoints for a durable snapshot.

## 8. UI rules

- Show the canonical status and timestamps; map legacy `ACCEPTED` to "Driver assigned".
- Show `EMERGENCY` prominently.
- Admin cancel requires a reason; exceptional IN_PROGRESS requires the approval reference.
- Do not cancel a completed ride; use the payment/refund screen.
- For an already cancelled ride, show the original actor/reason.
- Operator/Fleet screens should show masked customer data; Admin screens may show contact details.

## 9. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` / `PAYMENT_*` | Bad id/body or incomplete policy input |
| `403` | `FORBIDDEN` / `RIDE_CANCELLATION_NOT_ALLOWED` | Non-Admin or stage/exceptional rule |
| `404` | `RIDE_NOT_FOUND` | Ride missing |
| `409` | `RIDE_ALREADY_COMPLETED`, `INVALID_RIDE_STATUS`, `RIDE_OPERATION_CONFLICT` | State/race |
| `422` | `VALIDATION_ERROR` | Reason/body validation |
| `503` | `RIDE_SERVICE_UNAVAILABLE` | Pricing/routing dependency down |
