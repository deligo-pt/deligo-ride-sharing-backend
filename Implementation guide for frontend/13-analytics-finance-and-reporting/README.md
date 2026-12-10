# 13 — Analytics, Finance and Reporting

This folder covers the Admin dashboard, trends, CSV export, financial ledger and pricing rules.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md). All routes are
Admin-only.

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Admin panel: dashboard and trends](admin-panel-dashboard.md) | Summary cards and time series |
| [Admin panel: exports](admin-panel-exports.md) | CSV report download |
| [Admin panel: finance and pricing](admin-panel-finance-and-pricing.md) | Ledger and pricing rules |
| [Shared: reporting formats](shared-reporting-formats.md) | JSON vs CSV, fields and caveats |

## 2. Endpoint map

| Method | Path | Response |
|---|---|---|
| GET | `/api/v1/analytics/dashboard` | JSON envelope |
| GET | `/api/v1/analytics/trends` | JSON envelope |
| GET | `/api/v1/analytics/export` | Raw CSV |
| GET | `/api/v1/finances/ledger` | JSON envelope |
| GET | `/api/v1/pricing` | JSON envelope |
| PATCH | `/api/v1/pricing/:vehicleType` | JSON envelope |

## 3. Important

`GET /api/v1/analytics/export` does **not** use the JSON envelope. It returns `text/csv` with a
`Content-Disposition` attachment. Do not call `response.json()`.

The analytics dashboard's platform commission is hard-coded at 20% of completed revenue, while the
finance ledger uses each pricing rule's `adminFeePercentage`. The two numbers can differ.
