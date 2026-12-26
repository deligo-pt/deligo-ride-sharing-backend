# Admin Panel: Ride Oversight

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## Permissions

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes. "Step-up" means the request also needs
`X-Step-Up-Token`
([how](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).

| Endpoint | Permission | Step-up |
|---|---|---|
| `GET /admin/rides`, `/metrics`, `/:rideId`, `/:rideId/history` | `admin:ride:view` | none |
| `POST /admin/rides/:rideId/cancel` (and `PATCH /rides/:id/admin-cancel`) | `admin:ride:cancel` | `ACCOUNT_SECURITY_CHANGE` |
| `POST /admin/rides/:rideId/terminate` | `admin:ride:terminate` | `ACCOUNT_SECURITY_CHANGE` |
| `POST /admin/approvals/:approvalId/approve`, `/reject` (terminations) | `admin:ride:terminate-approve` | `ACCOUNT_SECURITY_CHANGE` |
| `POST /admin/rides/:rideId/reassign` | `admin:dispatch:reassign` | `ACCOUNT_SECURITY_CHANGE` |
| `GET /admin/approvals`, `/:approvalId` | `admin:approval:view` | none |
| `POST /rides/recurring/evaluate` | `admin:dispatch:retry` | none |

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

## 4. Cancel (rides that have not started)

### `POST /api/v1/admin/rides/:rideId/cancel`

```json
{
  "reasonCode": "CUSTOMER_SUPPORT",
  "reason": "Customer requested cancellation via support",
  "note": "Optional detail",
  "cancellationFeeReference": "FEE-123"
}
```

Rules:

- `reasonCode` (from the setting `cancellation.reasons.admin`) or `reason` (5-500 chars) is required.
- `202` with `data.pendingApproval: true` means that a policy needs another administrator: see
  [Cancellation & Refunds](../23-cancellation-and-refunds/README.md#7-admin-panel).
- Not allowed for `COMPLETED` (`409 RIDE_ALREADY_COMPLETED`) or `CANCELLED` (idempotent return).
- A ride that is `IN_PROGRESS`, or in `EMERGENCY` after it started, **cannot** be cancelled here:
  `403 RIDE_CANCELLATION_NOT_ALLOWED`. Use termination (section 4a). There is no `exceptional` flag.
- A ride in `EMERGENCY` that never started (`startedAt` is null) can be cancelled. Reassign is
  refused with `409` for any ride in `EMERGENCY`; see [emergency rides](shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).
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
- **Refunds:** a paid ride cancelled before the trip started is refunded automatically, without the
  cancellation fee. Rides cancelled with a `cancellationFeeReference` of your own and terminated trips
  are not: use `POST /admin/rides/:rideId/refund`
  ([guide](../23-cancellation-and-refunds/README.md#7-admin-panel)). Reassigning an unpaid
  ride answers `409 RIDE_PAYMENT_REQUIRED`.

## 4a. Terminate a ride in progress (two administrators)

A ride under way ends without its Driver only this way: one administrator asks, a **different** one
approves.

### Step 1: `POST /api/v1/admin/rides/:rideId/terminate`

Send `X-Step-Up-Token`. An `Idempotency-Key` header is optional but recommended.

```json
{
  "outcome": "CANCELLED",
  "reason": "Safety incident reported",
  "finalDistanceKm": 4.2,
  "finalDurationMinutes": 11
}
```

| Field | Rule |
|---|---|
| `outcome` | `CANCELLED` or `COMPLETED` |
| `reason` | 5-500 chars |
| `finalDistanceKm`, `finalDurationMinutes` | Optional positive numbers, used to price a `COMPLETED` ride |

Unknown fields are `422`.

`202`:

```json
{
  "success": true,
  "statusCode": 202,
  "message": "The termination is awaiting a second approval",
  "data": {
    "approvalId": "ap1...",
    "status": "PENDING",
    "expiresAt": "2026-12-12T12:00:00.000Z",
    "payloadHash": "<64 hex characters>"
  }
}
```

**The ride has not changed yet.** Show "awaiting approval".

### Step 2: the second administrator

1. `GET /api/v1/admin/approvals` (default `scope=awaiting_me`), then
   `GET /api/v1/admin/approvals/:approvalId`. Show the ride, outcome and reason.
2. `POST /api/v1/admin/approvals/:approvalId/approve` with `X-Step-Up-Token`:

   ```json
   { "expectedPayloadHash": "<payloadHash of what was reviewed>", "note": "Confirmed with support" }
   ```

   `note` is optional (3-500). `200` `Request approved`; the ride is cancelled or completed in the same
   step.
3. Or `POST /api/v1/admin/approvals/:approvalId/reject` with `{ "note": "..." }` (3-500, required).

The requester can withdraw it with `POST /api/v1/admin/approvals/:approvalId/cancel`
`{ "reason": "..." }`.

### Termination errors

| Status | `code` | Cause |
|---|---|---|
| `409` | `RIDE_EXCEPTIONAL_TERMINATION_DISABLED` | The server setting `rides.in_progress_cancellation.enabled` is off. It is **off by default**: hide the action or explain |
| `409` | `INVALID_RIDE_STATUS` | The ride is not `IN_PROGRESS` or `EMERGENCY` |
| `409` | `ADMIN_APPROVAL_ALREADY_PENDING` | A request for this ride is already waiting |
| `409` | `ADMIN_APPROVER_UNAVAILABLE` | No other administrator can approve |
| `403` | `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN` | The requester tried to approve |
| `409` | `ADMIN_APPROVAL_PAYLOAD_CHANGED` | `expectedPayloadHash` does not match: reload |
| `409` | `ADMIN_APPROVAL_STALE` | The ride changed since the request: submit again |
| `409` | `ADMIN_APPROVAL_EXPIRED` / `ADMIN_APPROVAL_NOT_PENDING` | Too late, or already decided |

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
- Admin cancel requires a reason. For a ride under way offer **Terminate** (section 4a), not Cancel.
- Do not cancel a completed ride; use the refund screen.
- For an already cancelled ride, show the original actor/reason.
- Operator/Fleet screens should show masked customer data; Admin screens may show contact details.

## 9. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `BAD_REQUEST` / `PAYMENT_*` | Bad id/body or incomplete policy input |
| `403` | `RBAC_ROLE_FORBIDDEN` / `RBAC_PERMISSION_DENIED` | Not an Admin, or missing the permission |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Missing or wrong step-up token |
| `403` | `RIDE_CANCELLATION_NOT_ALLOWED` | The ride's stage does not allow cancellation |
| `404` | `RIDE_NOT_FOUND` | Ride missing |
| `409` | `RIDE_ALREADY_COMPLETED`, `INVALID_RIDE_STATUS`, `RIDE_OPERATION_CONFLICT` | State/race |
| `422` | `VALIDATION_ERROR` | Reason/body validation |
| `503` | `RIDE_SERVICE_UNAVAILABLE` | Pricing/routing dependency down |
