# Part 10 — Postman

Part 10 adds **no new HTTP endpoints**, so the unified Postman collection gains no new endpoint
folders. The dispatch integration is internal enforcement that runs inside the endpoints the
collection already covers.

## 1. Observable behaviour through existing requests

| Existing request | Now demonstrates |
|---|---|
| `PATCH /profile/me` (`{ "isAvailable": true }`) | Go-online blocked for an ineligible Driver → `403 DRIVER_NOT_ELIGIBLE` with structured `errorSources`. |
| `GET /drivers/me/eligibility` | The exact `status`, `reasonCodes`, `canonicalReasons` that block go-online and dispatch. |
| `GET /admin/driver-eligibility/:driverProfileId/audit` | The four new audit actions (`DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`, `ELIGIBILITY_RESTORED`) with `?action=` filtering. |
| `POST /rides` | The pre-dispatch gate silently skips and audits a Driver who became ineligible after discovery. |

## 2. Why no new folders

Parts 6–9 added folders because each introduced new endpoints (associations, vehicles, assignments,
eligibility management). Part 10 introduces no endpoint, so duplicating the collection would add
requests that only re-hit existing endpoints. The authoritative verification is the service suite
(`npm run test:dispatch-integration`), which exercises the dispatch integration directly and checks
the audit rows.

## 3. Manual verification

To observe the new behaviour manually with the seeded accounts:

1. Suspend a ready Driver's Vehicle or Operator in the admin panel.
2. `PATCH /profile/me` as that Driver with `{ "isAvailable": true }` → expect `403 DRIVER_NOT_ELIGIBLE`.
3. `GET /admin/driver-eligibility/:driverProfileId/audit?action=DISPATCH_RESTRICTED` → expect the
   restriction row with reason codes and `redis.locationRemoved`.
