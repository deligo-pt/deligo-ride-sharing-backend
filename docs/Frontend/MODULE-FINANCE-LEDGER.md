# Finance and Ledger

## Navigation

- Module Purpose
- Panels That Use This Module
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Analytics, Fare and Pricing, Ride Management.

## Module Purpose

Finance and Ledger gives Admins the money totals of completed rides: revenue, platform commission and driver earnings. It is read-only.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Admin Panel | Read the financial ledger summary. |
| Super Admin Panel | Everything the Admin Panel can do. |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Financial ledger summary | GET | `/api/v1/finances/ledger` | Admin Panel, Super Admin Panel |

## API Reference

### Financial ledger summary

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/finances/ledger` |
| **Purpose** | Shows total revenue, the platform's commission and the drivers' share over completed rides. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `startDate` (ISO 8601 datetime, optional) - Range start.; `endDate` (ISO 8601 datetime, optional) - Range end. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Financial ledger summary |

Totals over completed rides (optionally limited to a date range).

`platformCommission` is the sum, over the completed rides in range, of each ride's `finalFare` times the `adminFeePercentage` of that ride's vehicle type (see *List pricing rules*; 20% for a type without a rule), and `driverEarnings` is `totalRevenue` minus that commission. This differs from the dashboard's `platformCommission`, which is a fixed 20% of all revenue.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `startDate` | ISO 8601 datetime (UTC, `Z`) | No | Start of the range. |
| `endDate` | ISO 8601 datetime (UTC, `Z`) | No | End of the range. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Financial ledger retrieved successfully",
  "data": {
    "totalRevenue": 1250.4,
    "platformCommission": 187.56,
    "driverEarnings": 1062.84,
    "totalCompletedRides": 143
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid date. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Only `COMPLETED` rides are counted, summing `finalFare`.
- The date range filters on the ride's **creation** time (`createdAt`), not on its completion time.
- Without dates, all completed rides are counted.
- Commission per ride is `finalFare` times the `adminFeePercentage` of the ride's vehicle type (20 percent if the type has no rule). `driverEarnings` is revenue minus commission.
- The result is a summary only; it does not list individual rides or payouts. Whether drivers are actually paid out through the platform is Not verified.

**Frontend integration notes (recommendations)**

- Show the amounts as money in the currency your product uses (the API returns plain numbers; Needs backend confirmation: code labels amounts in USD).
- Do not compare `platformCommission` with the dashboard's commission: the dashboard uses a fixed 20 percent.

Related Documentation: API Error Handling.

## Not Available Today

There are no APIs for wallets, payouts, payment methods, refunds or per-ride ledger lines. The data model contains `Payment`, `Wallet` and `WalletTransaction` tables, but no endpoint reads or changes them (Not verified for internal use). Do not design payment or payout screens against this backend without confirming with the backend team.

## Related Modules

- Fare and Pricing: `adminFeePercentage` per vehicle type drives the commission split.
- Analytics: the dashboard uses a different, fixed 20 percent commission.

## Frontend Implementation Notes

- Label the two commission figures clearly if both are shown, because they can differ.
- The response has no currency code (Needs backend confirmation).
