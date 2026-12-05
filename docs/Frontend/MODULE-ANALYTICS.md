# Analytics

## Navigation

- Module Purpose
- Panels That Use This Module
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Finance and Ledger, Ride Management, Driver and KYC.

## Module Purpose

Analytics provides the Admin dashboard numbers, a revenue and rides trend, and CSV exports. It is read-only.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Admin Panel | Load the dashboard summary, trends, and download CSV reports. |
| Super Admin Panel | Everything the Admin Panel can do. |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Dashboard summary | GET | `/api/v1/analytics/dashboard` | Admin Panel, Super Admin Panel |
| Trends over time | GET | `/api/v1/analytics/trends` | Admin Panel, Super Admin Panel |
| Export a CSV report | GET | `/api/v1/analytics/export` | Admin Panel, Super Admin Panel |

## API Reference

### Dashboard summary

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/dashboard` |
| **Purpose** | Gives the Admin home screen its headline numbers. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Dashboard summary |

Platform summary: ride volumes by final status, revenue figures, customer and driver counts.

**`platformCommission` here is a fixed 20% of `totalRevenue`.** It does not use the pricing rules. The *Financial ledger summary* calculates the commission per ride from each vehicle type's `adminFeePercentage` (20% by default), so the two figures can differ once a pricing rule uses another percentage, and they also cover different rides when the ledger is limited to a date range. `totalRevenue` and `averageRideValue` are over all completed rides, and `totalCustomers` counts every Customer account.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Dashboard summary retrieved successfully",
  "data": {
    "rideVolumes": {
      "COMPLETED": 0,
      "CANCELLED": 0,
      "EMERGENCY": 0
    },
    "financials": {
      "totalRevenue": 0,
      "platformCommission": 0,
      "averageRideValue": 0
    },
    "ecosystem": {
      "totalCustomers": 0,
      "totalActiveDrivers": 0
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- `rideVolumes` counts rides in the final or emergency statuses `COMPLETED`, `CANCELLED` and `EMERGENCY` across all time. Other statuses are not counted.
- `financials` are computed from completed rides. `platformCommission` is fixed at 20 percent of revenue (see the note above).
- `totalCustomers` counts all users with the role `CUSTOMER`. `totalActiveDrivers` counts driver profiles with KYC `APPROVED` that are currently available (online).
- There is no date filter and no caching: each call recalculates from the database.

**Frontend integration notes (recommendations)**

- Refresh on demand rather than on a short timer; the queries scan all rides.

Related Documentation: API Error Handling.

### Trends over time

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/trends` |
| **Purpose** | Provides data for a revenue and rides chart. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `interval` (DAILY \| WEEKLY \| MONTHLY, required) - Bucket size.; `startDate` (ISO 8601 datetime, required) - Range start.; `endDate` (ISO 8601 datetime, required) - Range end. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Trends over time |

Ride/revenue trend buckets for a date range.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `interval` | enum | Yes | `DAILY`, `WEEKLY` or `MONTHLY`. |
| `startDate` | ISO 8601 datetime (UTC, `Z`) | Yes | Start of the range. |
| `endDate` | ISO 8601 datetime (UTC, `Z`) | Yes | End of the range. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Trends retrieved successfully",
  "data": [
    { "period": "2026-12-01", "revenue": 120.5, "rides": 9 },
    { "period": "2026-12-02", "revenue": 98.25, "rides": 7 }
  ]
}
```

`data` is an **array** (not an object), sorted by `period` ascending. Each item is `{ period, revenue, rides }`: `revenue` is the sum of `finalFare` and `rides` the number of **completed** rides created in that bucket (a bucket with no completed rides is not listed). `period` depends on `interval`: `yyyy-MM-dd` for `DAILY`, the start of the week (a Sunday, `yyyy-MM-dd`) for `WEEKLY`, and `yyyy-MM` for `MONTHLY`. Rides are filtered by their creation date within `startDate` and `endDate`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Missing or invalid `interval` / dates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Counts completed rides, grouped by the ride's creation date. Buckets without rides are not returned, so fill gaps in the chart yourself.
- Bucket boundaries use the server's local time zone (Not verified which one); treat day edges as approximate.
- The backend does not limit the range length.

**Frontend integration notes (recommendations)**

- Fill missing days or weeks with zero before drawing the chart.
- Keep ranges reasonable (for example 90 days); the whole range is loaded and grouped in memory by the backend.

Related Documentation: API Error Handling.

### Export a CSV report

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/analytics/export` |
| **Purpose** | Downloads rides or drivers as a CSV file. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `reportType` (REVENUE \| RIDES \| DRIVERS, required) - Which report. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Export a CSV report |

Downloads a CSV (`Content-Type: text/csv`, `Content-Disposition: attachment`). The body is **not** the JSON envelope: do not call `response.json()` on it in the frontend; treat it as a file/blob.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `reportType` | enum | Yes | `REVENUE`, `RIDES` or `DRIVERS`. |

**Success response** - `200`

The body is **CSV text** with headers `Content-Type: text/csv` and `Content-Disposition: attachment`, not the JSON envelope.

The file name is `report-<type>.csv` (`report-revenue.csv`, `report-rides.csv` or `report-drivers.csv`). The first line is the header.

| `reportType` | Columns | Rows |
|---|---|---|
| `REVENUE` or `RIDES` (identical output) | `Ride ID`, `Date`, `Status`, `Distance (km)`, `Final Fare (USD)` | Completed rides only, newest first. `Date` is the creation time in ISO 8601. |
| `DRIVERS` | `Driver ID`, `Name`, `Email`, `KYC Status`, `Total Rides`, `Avg Rating` | Every driver profile, newest first. A driver without a name shows `Unknown` and without an e-mail `N/A`. |

Values are written as they are, without quotes: a name or e-mail that contains a comma or a line break will break the columns of that row.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Missing / invalid `reportType`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- `REVENUE` and `RIDES` return the same file. There is no date filter: the file contains every completed ride.
- The header says `Final Fare (USD)`.

**Frontend integration notes (recommendations)**

- Request the file with the access token in the `Authorization` header (a plain link cannot do that), read the response as a blob, and save it with the file name from `Content-Disposition`.
- Open the CSV with a library that tolerates unquoted commas, or sanitise names before export; values are not escaped by the backend.

Related Documentation: API Error Handling.

## Related Modules

- Finance and Ledger: money totals with the per-vehicle-type commission.
- Ride Management: the rides that these numbers summarise.
- Driver and KYC: the driver export lists KYC status.

## Frontend Implementation Notes

- Dashboard, trends and ledger answer with the usual JSON envelope; the CSV export does not.
- All figures cover completed rides only. Cancelled rides appear only as counts on the dashboard.
- These endpoints compute from raw rides on every call, so avoid polling.
