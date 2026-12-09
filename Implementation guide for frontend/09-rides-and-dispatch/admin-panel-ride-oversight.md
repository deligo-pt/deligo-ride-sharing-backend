# Admin Panel: Ride Oversight

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. List rides

### `GET /api/v1/rides`

Query: `page?`, `limit?` (max 100), `status?` (`RideStatus`), `userId?` (Admin only).

Admin sees all rides. `userId` matches either the customer or the assigned Driver.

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

Admin rides include full customer and Driver contact summaries.

## 2. Detail

### `GET /api/v1/rides/:id`

`200` returns `data.ride` with stops ordered by sequence. Admin can read any ride.

## 3. Admin cancel

### `PATCH /api/v1/rides/:id/admin-cancel`

```json
{ "reason": "Customer requested cancellation via support" }
```

`reason` required, 5–500 characters.

Rules:

- Not allowed for `COMPLETED` or `CANCELLED` (`409`).
- Sets `CANCELLED`, `cancellationReason: "ADMIN_CANCELLED: ..."`, `cancelledAt`.
- Releases a promo redemption.
- Returns the Driver online only if eligible.
- Notifies customer and Driver.
- Emits `ride_status_updated`.

`200` returns `data` from `cancelRideByAdmin` (the updated ride).

## 4. Recurring evaluation

### `POST /api/v1/rides/recurring/evaluate`

Admin only.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring rides evaluated successfully",
  "data": {
    "evaluated": 10,
    "scheduled": 3,
    "skipped": 7,
    "errors": 0
  }
}
```

This is a manual trigger for the recurring engine. It scans active profiles, creates the next
`SCHEDULED` ride and queues dispatch.

## 5. Live operations

| Event | Where |
|---|---|
| `ride_status_updated` | Socket.IO ride room |
| `sos_alert` | Socket.IO `admin_security_desk` |
| `notification` | Socket.IO user room |
| `live_location` | Socket.IO ride room |

Use Socket.IO for live operations and `GET /rides/:id` for a durable snapshot.

## 6. UI rules

- Show the ride status, timestamps and cancellation reason.
- Show `EMERGENCY` prominently.
- Admin cancel requires a reason; confirm first.
- Do not use admin cancel for a completed ride; use the ledger/finance screen.
- For a ride already cancelled, show the original reason.

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` | Bad id/body |
| `403` | `FORBIDDEN` | Non-Admin |
| `404` | `NOT_FOUND` | Ride missing |
| `409` | `CONFLICT` | Ride already completed/cancelled or concurrent change |
| `422` | `VALIDATION_ERROR` | Reason too short/long |
