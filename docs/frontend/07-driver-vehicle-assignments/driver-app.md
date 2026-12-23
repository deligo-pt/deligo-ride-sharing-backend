# Driver App: My Vehicle Assignment

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

There is **no** Driver-facing assignment management endpoint. The Driver can only read the result:

- `GET /api/v1/vehicles/me` — the current vehicle plus `activeAssignment`;
- `GET /api/v1/drivers/me` — the Driver dashboard with a flat `vehicle`;
- `GET /api/v1/drivers/me/eligibility` — the authoritative eligibility verdict.

Assignments are created and changed by the Operator/Fleet Manager.

## 1. Read the current vehicle/assignment

`GET /api/v1/vehicles/me` returns `404` when there is no `ACTIVE` assignment:

```json
{
  "success": false,
  "statusCode": 404,
  "message": "No vehicle found for this driver. Please contact your Operator.",
  "code": "NOT_FOUND",
  "errorSources": [
    {
      "path": "",
      "message": "No vehicle found for this driver. Please contact your Operator."
    }
  ]
}
```

With an active assignment, `200` returns the vehicle detail. Key fields:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle retrieved successfully",
  "data": {
    "id": "v1...",
    "status": "APPROVED",
    "make": "Toyota",
    "model": "Corolla",
    "registrationPlate": "AA-12-BB",
    "vehicleType": "Sedan",
    "vehicleClass": "COMFORT",
    "activeAssignment": {
      "id": "a1...",
      "status": "ACTIVE",
      "assignedAt": "2026-12-10T09:00:00.000Z",
      "activatedAt": "2026-12-10T09:00:00.000Z"
    },
    "assignedDriver": {
      "id": "d1...",
      "licenseNumber": "DL-123456",
      "kycStatus": "APPROVED",
      "isAvailable": false
    },
    "documents": [],
    "currentDocuments": [],
    "history": []
  }
}
```

## 2. `GET /api/v1/drivers/me`

The dashboard returns `data.profile.vehicle` as the current vehicle or `null`. Use this for the home
screen; use `/vehicles/me` when you need the full vehicle detail/documents.

## 3. Assignment states the Driver can see

| Assignment status | Meaning |
|---|---|
| `ACTIVE` | Assigned and usable if otherwise eligible |
| `SUSPENDED` | Pair reserved but disabled; contact Operator |
| `TERMINATED` | Closed; no current vehicle |
| `REPLACED` | Closed by a new assignment |

A `SUSPENDED` assignment is not returned by `/vehicles/me` because that route looks for `ACTIVE`
only. Show "no active vehicle" and contact the Operator.

## 4. Eligibility

`GET /api/v1/drivers/me/eligibility` returns the authoritative `eligible`, `status`, `reasonCodes`,
`canonicalReasons`, `reasons`, `warnings`, `appliedOverrides` and `calculatedAt`.

Use `eligible` for "Go online". A successful `/vehicles/me` does not guarantee eligibility; the
assignment may be operationally invalid due to an expired document, Operator licence or association
change.

## 5. UI rules

- If `/vehicles/me` is `404`, show "No vehicle assigned. Contact your Operator."
- Show the plate, make/model, color and class from `/vehicles/me`.
- Do not show a "change vehicle" button; the Driver cannot do that.
- If the vehicle is `EXPIRED`/`SUSPENDED`/`DEACTIVATED`, show a read-only banner.
- Always check eligibility before the online toggle.

## 6. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token expired/revoked |
| `403` | `FORBIDDEN` | Account suspended/deactivated |
| `404` | `NOT_FOUND` | No Driver profile or no active assignment |
