# Driver App: My Vehicle

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The Driver has a read-only view of the vehicle from the current `ACTIVE` Driver–Vehicle assignment.
There are no Driver vehicle mutation routes.

## 1. Read the current vehicle

### `GET /api/v1/vehicles/me`

Requires a Driver Bearer token.

If the Driver has no `ACTIVE` assignment:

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

If an assignment exists, `200` returns the full vehicle detail:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle retrieved successfully",
  "data": {
    "id": "v1...",
    "status": "APPROVED",
    "approvalStatus": "APPROVED",
    "make": "Toyota",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "registrationPlate": "AA-12-BB",
    "licensePlate": "AA-12-BB",
    "passengerCapacity": 4,
    "capacity": 4,
    "vehicleCategory": "Sedan",
    "vehicleType": "Sedan",
    "vehicleClass": "COMFORT",
    "vin": "WVWZZZ1JZXW000001",
    "photoUrls": [],
    "operator": {
      "id": "o9b8...",
      "tradingName": "Deligo Urban",
      "status": "APPROVED"
    },
    "activeAssignment": {
      "id": "a1...",
      "status": "ACTIVE",
      "assignedAt": "2026-12-10T09:00:00.000Z",
      "activatedAt": "2026-12-10T09:00:00.000Z",
      "driverProfile": {
        "id": "d1...",
        "licenseNumber": "DL-123456",
        "kycStatus": "APPROVED",
        "isAvailable": false,
        "user": {
          "id": "u1...",
          "firstName": "Ana",
          "lastName": "Silva",
          "email": "ana@example.com",
          "phone": null
        }
      }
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

`documents` lists every version; `currentDocuments` one per category; `history` is newest first.

## 2. What the Driver can do

| Action | Allowed? |
|---|---|
| View the vehicle | Yes |
| View documents/history | Yes |
| Add/update a vehicle | No |
| Add/replace a document | No |
| Submit/suspend/deactivate | No |

If the vehicle is not approved, expired, suspended or missing, show the Operator/support message. The
Driver cannot fix it.

## 3. Eligibility

A vehicle being `APPROVED` is not enough. The Driver also needs:

- an active Operator association;
- an `ACTIVE` assignment to this vehicle;
- valid vehicle documents/dates;
- KYC approval and valid Driver documents.

Use `GET /api/v1/drivers/me/eligibility` for the authoritative verdict. A `GET /vehicles/me` success
does not mean the Driver is eligible.

## 4. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Missing/expired token |
| `404` | `NOT_FOUND` | No Driver profile or no active vehicle assignment |
| `403` | `FORBIDDEN` | Account suspended/deactivated |
