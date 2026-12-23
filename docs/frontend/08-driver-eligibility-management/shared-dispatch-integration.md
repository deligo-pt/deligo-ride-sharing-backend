# Shared: Eligibility and Dispatch Integration (Part 10)

This is the frontend contract for how the centralized eligibility verdict drives dispatch. Read it
with [shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md) and the ride guides
in [09 — Rides and dispatch](../09-rides-and-dispatch/README.md).

There is **no new endpoint** in Part 10. The behaviour below is enforced inside existing endpoints.

## 1. The dispatchable boundary

| `status` | May go online? | May receive a ride request? | May accept a ride? |
|---|---|---|---|
| `ELIGIBLE` | ✅ | ✅ | ✅ |
| `ELIGIBILITY_REVIEW` | ❌ | ❌ | ❌ |
| `NOT_ELIGIBLE` | ❌ | ❌ | ❌ |
| `TEMPORARILY_BLOCKED` | ❌ | ❌ | ❌ |

Use `eligible` (not `status` alone) for the Go-Online button. `qualified` explains whether the only
remaining issue is request context (an active ride or a vehicle-type mismatch).

## 2. Go-online errors and blocking-reason handling

`PATCH /api/v1/profile/me` with `{ "isAvailable": true }` runs eligibility. When it is refused:

```json
{
  "success": false,
  "statusCode": 403,
  "message": "You are not eligible to take rides right now.",
  "code": "DRIVER_NOT_ELIGIBLE",
  "errorSources": [
    { "path": "OPERATOR_SUSPENDED", "message": "Operator is suspended" },
    { "path": "VEHICLE_NOT_APPROVED", "message": "Assigned vehicle is not approved" }
  ]
}
```

Rules for the UI:

1. Branch on `403` + `code === 'DRIVER_NOT_ELIGIBLE'`. Do **not** retry in a loop; the state will not
   change by retrying.
2. Render `errorSources` as the blocking reasons. `path` is the reason code; `message` is the server
   wording.
3. Map each reason to a screen using
   [shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md) (group by scope, show
   the first actionable screen, list the rest).
4. If `errorSources` is empty, call `GET /api/v1/drivers/me/eligibility` for the full
   `canonicalReasons`.
5. Going offline (`isAvailable: false`) always succeeds.

The server removes any stale Redis availability/location record for the refused Driver, so the Driver
cannot be dispatched even if a client optimistically showed them "online".

## 3. Dispatch behaviour by status (customer side)

The customer does not see eligibility. `POST /api/v1/rides` still returns `data.dispatchedDriverIds`,
but that list only contains Drivers who passed the final live check.

| Driver state at request time | Effect on dispatch |
|---|---|
| `ELIGIBLE` + online | Included; receives a `RIDE_REQUEST` notification |
| `NOT_ELIGIBLE` / `TEMPORARILY_BLOCKED` / `ELIGIBILITY_REVIEW` | Excluded from discovery; never offered |
| Became ineligible after discovery | Skipped at the final check; dispatch continues to the next candidate |

So `dispatchedDriverIds` can be empty even when Drivers appear nearby. That is correct: no eligible
Driver was found. The customer UI shows the normal "looking for a driver" state; it must not surface a
Driver-side eligibility error.

## 4. Eligibility restoration UX (no auto-online)

When a Driver's eligibility returns to `ELIGIBLE` (a document approved, an Operator reinstated, a
block revoked), the Driver is **not** put online automatically:

- the verdict becomes `ELIGIBLE`, `isAvailable` stays whatever it was;
- the Driver must press Go Online, which calls `PATCH /profile/me { isAvailable: true }` again.

UI rules:

- After any eligibility-affecting action, refetch `GET /drivers/me/eligibility`.
- If `status` is `ELIGIBLE` but `isAvailable` is `false`, show the Go-Online button; never assume
  online.
- A Driver who went offline manually stays offline until they explicitly go online.
- Do not poll to detect restoration; refetch on screen focus and after document/association/vehicle
  actions.

## 5. Current ride when eligibility is lost

An eligibility restriction always blocks **new** dispatch. The current ride depends on its stage:

- `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` (not started): the ride is released back to
  `SEARCHING` for another Driver and the customer is told "Looking for another driver". Pressing Start
  before the release answers `403 DRIVER_NOT_ELIGIBLE` and releases it;
- `IN_PROGRESS`: the Driver finishes it and then stays offline;
- `resumeOnlineAfterRide` only puts them back online if they were online before the ride **and** are
  still eligible.

UI rules for the Driver app:

- Keep the screen and actions of an `IN_PROGRESS` trip available; do not show a "you are blocked"
  wall over it. For a ride that has not started, refetch it and leave the trip screen if it was
  released.
- Show a non-blocking banner ("New ride requests are paused until your eligibility is restored").
- After the ride completes, refetch eligibility before showing the online toggle; if not eligible,
  show the reason screen instead of "online".

## 6. Admin and Operator visibility

Eligibility-driven dispatch restrictions are visible through the existing eligibility read routes.

### Audit actions (Part 10)

| `action` | Meaning |
|---|---|
| `DISPATCH_RESTRICTED` | The Driver became non-dispatchable; their Redis records were removed. |
| `REDIS_INVALIDATED` | A stale Redis record was removed on a blocked go-online. |
| `PRE_DISPATCH_REJECTED` | The Driver failed the final check before a ride request; `metadata.rideId` says which ride. |
| `ELIGIBILITY_RESTORED` | The Driver returned to `ELIGIBLE`; not auto-onlined (`metadata.autoOnline: false`). |

All four are written with `actorRole: "SYSTEM"` and no human actor.

### Where to read them

| Role | Endpoint |
|---|---|
| Admin | `GET /api/v1/admin/driver-eligibility/:id/audit?action=DISPATCH_RESTRICTED` |
| Operator / Fleet Manager (`DRIVER_VIEW`) | `GET /api/v1/operator/driver-eligibility/:id/audit?action=DISPATCH_RESTRICTED` |
| Driver | `GET /api/v1/drivers/me/eligibility` (verdict only) |

The detail endpoints (`GET .../driver-eligibility/:id`) also return the current
`eligibility.status`, so a restricted Driver is visible without opening the audit tab.

### UI rules

- On the Driver detail, show `status`, `eligible` and `canonicalReasons` prominently.
- Add an "Dispatch activity" tab fed by the audit `action` filter; render `SYSTEM` rows without an
  actor name.
- For `PRE_DISPATCH_REJECTED`, show `metadata.rideId` and `metadata.reasonCodes` so support can explain
  a missed request.
- Do not offer a "put online" action. Only the Driver can go online.

## 7. What the client must never do

- Derive eligibility from KYC, registration, association or vehicle status.
- Treat a Redis/optimistic "online" state as proof the Driver is dispatchable.
- Auto-set `isAvailable: true` after restoration.
- Retry a `403 DRIVER_NOT_ELIGIBLE` in a loop.
- Cancel an `IN_PROGRESS` ride on the client because eligibility changed, or keep showing a released
  ride as the Driver's own.

## Stale locations and ride offers

- Each Driver's location entry has its own 5-minute heartbeat, refreshed by
  `PATCH /rides/location`. A Driver whose app stops reporting drops out of search even while others
  keep reporting.
- Only a Driver the ride was offered to can accept it. Being eligible is not enough.
