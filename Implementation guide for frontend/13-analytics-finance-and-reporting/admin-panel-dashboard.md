# Admin Panel: Dashboard and Trends

Permissions (`SUPER_ADMIN` passes; an `ADMIN` without the code gets `403 RBAC_PERMISSION_DENIED`):
dashboard `admin:dashboard:view`, trends `admin:report:view`.

## 1. Dashboard

### `GET /api/v1/analytics/dashboard`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Dashboard summary retrieved successfully",
  "data": {
    "rideVolumes": {
      "COMPLETED": 120,
      "CANCELLED": 8,
      "EMERGENCY": 1
    },
    "financials": {
      "totalRevenue": 1540.5,
      "platformCommission": 308.1,
      "averageRideValue": 12.84
    },
    "ecosystem": {
      "totalCustomers": 400,
      "totalActiveDrivers": 35
    }
  }
}
```

- `rideVolumes` counts only `COMPLETED`, `CANCELLED`, `EMERGENCY`.
- `totalRevenue` sums `finalFare` of completed rides.
- `platformCommission` is **20% of totalRevenue**, not the pricing-rule fee.
- `averageRideValue` = totalRevenue / completed rides.
- `totalActiveDrivers` = approved KYC + `isAvailable: true`.

## 2. Trends

### `GET /api/v1/analytics/trends`

Query:

| Field | Rule |
|---|---|
| `interval` | `DAILY`, `WEEKLY`, `MONTHLY` |
| `startDate` | ISO datetime |
| `endDate` | ISO datetime |

Only completed rides are included.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Trends retrieved successfully",
  "data": [
    { "period": "2026-12-01", "revenue": 120.5, "rides": 10 },
    { "period": "2026-12-02", "revenue": 180.2, "rides": 14 }
  ]
}
```

`period` formats:

| Interval | Format |
|---|---|
| `DAILY` | `YYYY-MM-DD` |
| `WEEKLY` | week-start `YYYY-MM-DD` |
| `MONTHLY` | `YYYY-MM` |

Trends are sorted by period ascending. Empty periods are not filled; only periods with completed
rides appear.

## 3. Errors

| Status | Cause |
|---|---|
| `403` | Non-Admin |
| `422` | Missing/bad interval/dates |
| `500` | Unexpected server error |
