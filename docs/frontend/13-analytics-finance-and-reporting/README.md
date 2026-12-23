# 13 — Analytics, Finance and Reporting

This folder covers the Admin dashboard, trends, CSV export, financial ledger and pricing configurations.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md). All routes are
Admin-only, and the `ADMIN` role alone grants nothing: each route needs the permission below, else
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes. Step-up means the request also needs
`X-Step-Up-Token` with that scope
([how](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Admin panel: dashboard and trends](admin-panel-dashboard.md) | Summary cards and time series |
| [Admin panel: exports](admin-panel-exports.md) | CSV report download |
| [Admin panel: finance and pricing](admin-panel-finance-and-pricing.md) | Ledger and pricing configurations |
| [Shared: reporting formats](shared-reporting-formats.md) | JSON vs CSV, fields and caveats |

## 2. Endpoint map

| Method | Path | Response | Permission | Step-up |
|---|---|---|---|---|
| GET | `/api/v1/analytics/dashboard` | JSON envelope | `admin:dashboard:view` | none |
| GET | `/api/v1/analytics/trends` | JSON envelope | `admin:report:view` | none |
| GET | `/api/v1/analytics/export` | Raw CSV | `admin:report:export` | `SENSITIVE_DATA_ACCESS` |
| GET | `/api/v1/finances/ledger` | JSON envelope | `admin:wallet-ledger:view` | none |
| GET | `/api/v1/admin/pricing/configs` | JSON envelope | `admin:pricing-config:view` | none |
| PATCH | `/api/v1/admin/pricing/configs/:configId` | JSON envelope | `admin:pricing-config:manage` | `GLOBAL_PRICING_CONFIG_CHANGE` |

These are two of the pricing routes. The full list is in
[finance and pricing](admin-panel-finance-and-pricing.md#2-pricing-configurations).

## 3. Important

`GET /api/v1/analytics/export` does **not** use the JSON envelope. It returns `text/csv` with a
`Content-Disposition` attachment. Do not call `response.json()`.

The analytics dashboard's platform commission is hard-coded at 20% of completed revenue, while the
finance ledger uses each older per-vehicle pricing rule's `adminFeePercentage`. The two numbers can differ.
