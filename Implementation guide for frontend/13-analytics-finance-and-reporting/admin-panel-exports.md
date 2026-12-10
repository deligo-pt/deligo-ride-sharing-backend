# Admin Panel: CSV Exports

## 1. Endpoint

`GET /api/v1/analytics/export?reportType=REVENUE`

Admin only. `reportType` is required: `REVENUE`, `RIDES`, `DRIVERS`.

## 2. Response

This route does **not** return the JSON envelope.

```http
200 OK
Content-Type: text/csv
Content-Disposition: attachment; filename=report-revenue.csv
```

Body: raw CSV text.

## 3. Columns

### `REVENUE` and `RIDES`

Both use the same completed-ride columns:

```text
Ride ID,Date,Status,Distance (km),Final Fare (USD)
```

- Only completed rides.
- Newest first.
- `Date` is ISO.
- `Distance`/`Final Fare` formatted with 2 decimals.

### `DRIVERS`

```text
Driver ID,Name,Email,KYC Status,Total Rides,Avg Rating
```

All Driver profiles, newest first. Missing names become `Unknown`; missing email becomes `N/A`.

## 4. Frontend handling

```js
const res = await fetch(`${API}/analytics/export?reportType=REVENUE`, {
  headers: { Authorization: `Bearer ${accessToken}` },
});
if (!res.ok) throw new Error('Export failed');
const blob = await res.blob();
const url = URL.createObjectURL(blob);
const a = document.createElement('a');
a.href = url;
a.download = 'report-revenue.csv';
a.click();
URL.revokeObjectURL(url);
```

Do not call `res.json()`.

## 5. Caveats

- The CSV does not include a BOM; some spreadsheet apps may need UTF-8 import selection.
- Values are plain comma-joined; fields are not quoted/escaped. Do not assume arbitrary characters
  in generated fields.
- There is no date filter on the export route.
- `REVENUE` and `RIDES` currently return the same columns.

## 6. Errors

| Status | Cause |
|---|---|
| `403` | Non-Admin |
| `422` | Missing/bad `reportType` |
