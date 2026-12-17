# 08 — Driver Eligibility Management

This folder covers the centralized Driver eligibility verdict, history, audit, Operator visibility
and Admin overrides. It also covers how the verdict drives dispatch (Part 10: go-online gating, the
pre-dispatch check, restoration and mid-ride behaviour).

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

> **Route note:** the Driver routes are `GET /api/v1/drivers/me/eligibility` and
> `GET /api/v1/drivers/me/eligibility/history`. There is no `/api/v1/driver-eligibility/me` route in
> the mounted router.

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Driver app: eligibility](driver-app.md) | Verdict, statuses and reason actions |
| [Operator panel: eligibility](operator-panel.md) | Associated Driver verdicts and rechecks |
| [Admin panel: eligibility management](admin-panel.md) | Queue, filters, detail, audit, recheck, overrides |
| [Shared: verdict and reason catalog](shared-verdict-and-reason-catalog.md) | Statuses, severity, every canonical reason |
| [Shared: overrides and audit](shared-overrides-and-audit.md) | BLOCK/EXEMPTION, revocation, history |
| [Shared: eligibility and dispatch integration](shared-dispatch-integration.md) | Go-online gating, dispatch behaviour, restoration, mid-ride, visibility |
| [Errors and troubleshooting](errors-and-troubleshooting.md) | Domain errors and UI handling |

## 2. Endpoint map

### Driver

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/drivers/me/eligibility` | Driver |
| GET | `/api/v1/drivers/me/eligibility/history` | Driver |

### Operator / Fleet Manager

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/operator/driver-eligibility` | `DRIVER_VIEW` |
| GET | `/api/v1/operator/driver-eligibility/:driverProfileId` | `DRIVER_VIEW` |
| GET | `/api/v1/operator/driver-eligibility/:driverProfileId/history` | `DRIVER_VIEW` |
| GET | `/api/v1/operator/driver-eligibility/:driverProfileId/audit` | `DRIVER_VIEW` |
| POST | `/api/v1/operator/driver-eligibility/:driverProfileId/recheck` | `DRIVER_VIEW` |

### Admin

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/admin/driver-eligibility` | `admin:driver-eligibility:view` |
| GET | `/api/v1/admin/driver-eligibility/:driverProfileId` | `admin:driver-eligibility:view` |
| GET | `/api/v1/admin/driver-eligibility/:driverProfileId/history` | `admin:driver-eligibility:view` |
| GET | `/api/v1/admin/driver-eligibility/:driverProfileId/audit` | `admin:driver-eligibility:view` |
| POST | `/api/v1/admin/driver-eligibility/:driverProfileId/recheck` | `admin:driver-eligibility:view` |
| PATCH | `/api/v1/admin/driver-eligibility/:driverProfileId/compliance` | `admin:driver-document:verify` |
| POST | `/api/v1/admin/driver-eligibility/:driverProfileId/overrides` | `SUPER_ADMIN` only |
| PATCH | `/api/v1/admin/driver-eligibility/:driverProfileId/overrides/:overrideId/revoke` | `SUPER_ADMIN` only |

## 3. Canonical statuses

| Status | Meaning |
|---|---|
| `ELIGIBLE` | May receive dispatch now |
| `ELIGIBILITY_REVIEW` | A review/soft blocker applies; not dispatchable |
| `NOT_ELIGIBLE` | A hard blocker applies |
| `TEMPORARILY_BLOCKED` | A temporary/compliance restriction applies |

The status is derived from reason severity:

1. any `TEMPORARY` reason -> `TEMPORARILY_BLOCKED`;
2. any `BLOCKING` reason -> `NOT_ELIGIBLE`;
3. any `REVIEW` reason -> `ELIGIBILITY_REVIEW`;
4. otherwise `ELIGIBLE`.

## 4. The verdict object

```json
{
  "driverProfileId": "d1...",
  "status": "NOT_ELIGIBLE",
  "eligible": false,
  "qualified": false,
  "isAvailable": false,
  "reasonCodes": ["DRIVER_VEHICLE_ASSIGNMENT_MISSING"],
  "canonicalReasons": [
    {
      "code": "DRIVER_VEHICLE_ASSIGNMENT_MISSING",
      "scope": "ASSIGNMENT",
      "message": "The Driver has no active Vehicle assignment",
      "severity": "BLOCKING"
    }
  ],
  "reasons": [
    {
      "code": "VEHICLE_ASSIGNMENT_MISSING",
      "scope": "ASSIGNMENT",
      "message": "The Driver has no active Vehicle assignment"
    }
  ],
  "warnings": [],
  "appliedOverrides": [],
  "calculatedAt": "2026-12-10T09:00:00.000Z"
}
```

| Field | Meaning |
|---|---|
| `status` | Canonical status |
| `eligible` | May receive a dispatch/go online now |
| `qualified` | Eligible apart from request context (active ride, vehicle type) |
| `reasonCodes` | Legacy/engine codes kept for compatibility |
| `canonicalReasons` | Central reason objects; use these for UI |
| `reasons` | Detailed legacy reasons |
| `warnings` | Non-blocking gaps |
| `appliedOverrides` | Active overrides that changed the verdict |
| `calculatedAt` | Calculation time |

## 5. Not an HTTP batch feature

There is no Admin HTTP endpoint to "recalculate all eligibility" or "run expiry batch". Expiry and
eligibility are recalculated:

- on vehicle list/detail reads;
- by the vehicle expiry background sweep;
- after KYC/document/association/vehicle/assignment/account changes;
- per Driver through the recheck endpoint;
- at booking/dispatch/acceptance through the internal fail-closed dispatch check.

If a batch endpoint is required, it needs a backend change.

## 6. Reason codes

The complete 23-code canonical catalog and user actions are in
[shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md). Use
`canonicalReasons`, not `reasonCodes`, for UI.

## 7. Dispatch integration (Part 10)

The verdict is enforced on every dispatch path; no new endpoint was added. The key client rules:

- Only `ELIGIBLE` Drivers can go online and receive requests; the other three statuses are blocked.
- A refused go-online is `403 DRIVER_NOT_ELIGIBLE` with blocking reasons in `errorSources`.
- `dispatchedDriverIds` only lists Drivers who passed the final pre-dispatch check; it can be empty.
- Restoration to `ELIGIBLE` never auto-onlines the Driver — they must go online again.
- Losing eligibility releases a ride that has not started (`DRIVER_ASSIGNED`, `DRIVER_ARRIVING`,
  `DRIVER_ARRIVED`) back to `SEARCHING`. An `IN_PROGRESS` ride is finished by the Driver, who then
  stays offline.
- Admin/Operator can read `DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED` and
  `ELIGIBILITY_RESTORED` in the audit.

Full detail: [shared-dispatch-integration.md](shared-dispatch-integration.md).
