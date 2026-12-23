# Shared: Reporting Formats and Caveats

## 1. JSON endpoints

`/analytics/dashboard`, `/analytics/trends`, `/finances/ledger`, `/admin/pricing/*` use the normal envelope:

```json
{ "success": true, "statusCode": 200, "message": "...", "data": {} }
```

## 2. CSV endpoint

`/analytics/export` is special:

- `Content-Type: text/csv`
- `Content-Disposition: attachment; filename=report-<type>.csv`
- raw CSV body
- no `success`/`data` envelope
- no `meta`

Handle with `response.blob()`.

## 3. Commission difference

| Screen | Commission |
|---|---|
| Dashboard `platformCommission` | 20% of completed revenue |
| Finance `platformCommission` | sum of each ride's pricing-rule fee, fallback 20% |

Do not assume they match. Label dashboard as an estimate/summary if the ledger is authoritative.

## 4. Date filters

- Trends: required `startDate`/`endDate`.
- Ledger: optional `startDate`/`endDate`.
- Export: no date filter.
- All dates ISO 8601.

## 5. Currency

The wallet currency is `EUR` (new wallets default to it, and so does the seed). The API returns numbers, not formatted currency strings.
Format on the client with the product locale.

## 6. Missing periods

Trends only include periods with completed rides. If the chart needs a continuous axis, fill missing
periods client-side with zero.

## 7. Empty data

- Dashboard returns zeros.
- Trends returns `[]`.
- Ledger returns zeros.
- Pricing configuration lists return `data.configs: []` when there are none.

## 8. Admin only

All routes in this folder are `ADMIN`/`SUPER_ADMIN`. A non-Admin gets `403`.
