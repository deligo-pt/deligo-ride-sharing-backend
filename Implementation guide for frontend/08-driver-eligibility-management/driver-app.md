# Driver App: Eligibility

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Read the verdict

### `GET /api/v1/drivers/me/eligibility`

This is the real route. There is no `/api/v1/driver-eligibility/me` in the mounted router.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver is not eligible for dispatch",
  "data": {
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
        "message": "The Driver has no active Vehicle assignment"
      }
    ],
    "warnings": [],
    "appliedOverrides": [],
    "calculatedAt": "2026-12-10T09:00:00.000Z"
  }
}
```

The controller strips `scope`/`severity` from `reasons[]`; use `canonicalReasons` for the full
objects. `appliedOverrides` entries are `{ id, kind, reason, expiresAt }`.

## 2. Status display

| `status` | UI |
|---|---|
| `ELIGIBLE` | Green: "You can go online" |
| `ELIGIBILITY_REVIEW` | Amber: "Action needed / under review" |
| `NOT_ELIGIBLE` | Red: "You cannot receive rides" |
| `TEMPORARILY_BLOCKED` | Red/amber: "Temporarily restricted" |

Use `eligible` for the Go Online button, not `status` alone. `qualified` explains whether the
remaining issue is only request context (active ride or vehicle type).

## 3. History

### `GET /api/v1/drivers/me/eligibility/history`

Query: `trigger?` (an `EligibilityTrigger`), `eligible?` (`true`/`false`), `page?`, `limit?` (max
100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Your eligibility history retrieved successfully",
  "data": {
    "driverProfileId": "d1...",
    "history": [
      {
        "id": "h1...",
        "driverProfileId": "d1...",
        "seq": 12,
        "previousEligible": true,
        "eligible": false,
        "reasonCodes": ["DRIVER_VEHICLE_ASSIGNMENT_MISSING"],
        "trigger": "ASSIGNMENT_CHANGE",
        "createdAt": "2026-12-10T09:00:00.000Z"
      }
    ],
    "total": 1
  },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  }
}
```

History records **changes** in standing, not every check. `trigger` says what caused it. The
`reasonCodes` are legacy/engine codes; there is no canonical object in this row.

## 4. What to show for each reason

Group `canonicalReasons` by `scope` and show the highest priority first:

1. `TEMPORARY` / `TEMPORARILY_BLOCKED`
2. `BLOCKING`
3. `REVIEW`
4. `warnings`

| Scope | Screen |
|---|---|
| `ACCOUNT` | Account/status card + support |
| `REGISTRATION` | Driver registration screen |
| `QUALIFICATION` | Licence/IMT/Group 2 screen |
| `DOCUMENTS` | Driver documents screen |
| `OPERATOR` | Association/Operator card |
| `CONTRACT` | Association contract card |
| `ASSOCIATION` | Association screen |
| `VEHICLE` | Vehicle card |
| `ASSIGNMENT` | Vehicle assignment card |
| `COMPLIANCE` | Support/compliance message |

The full code-to-action table is in
[shared-verdict-and-reason-catalog.md](shared-verdict-and-reason-catalog.md).

## 5. Going online

`PATCH /api/v1/profile/me` with `{ "isAvailable": true }` runs eligibility. A refusal is
`403 DRIVER_NOT_ELIGIBLE` with reason codes in `errorSources[].path`.

- Going offline is always allowed.
- A Driver already on a ride finishes it.
- A Driver whose eligibility is revoked mid-ride stays offline afterwards.

## 6. UI rules

- Always request a fresh verdict when the online screen opens.
- Do not cache `eligible` for long; it changes after documents, association, vehicle, assignment or
  account changes.
- Show `calculatedAt` as "Last checked".
- `warnings` do not block dispatch but should be shown as non-blocking notices.
- `appliedOverrides` can explain why a normally blocking reason is absent; show the Admin reason and
  expiry.
- A `BLOCK` override is a compliance restriction, not a bug. Show support contact, not a retry loop.

## 7. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token |
| `403` | `FORBIDDEN` | Not a Driver / suspended |
| `403` | `DRIVER_NOT_ELIGIBLE` | Go-online refused |
| `404` | `NOT_FOUND` | No Driver profile |
| `422` | `VALIDATION_ERROR` | Bad history query |
