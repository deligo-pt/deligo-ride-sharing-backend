# Admin Panel: CSV Exports

## 1. Endpoint

`GET /api/v1/analytics/export?reportType=REVENUE`

Admin only. `reportType` is required: `REVENUE`, `RIDES`, `DRIVERS`.

Requires the permission `admin:report:export` **and** a step-up token with scope
`SENSITIVE_DATA_ACCESS`
([step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)):

```http
POST /api/v1/auth/step-up
{ "scope": "SENSITIVE_DATA_ACCESS", "code": "482913" }
```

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
  headers: {
    Authorization: `Bearer ${accessToken}`,
    'X-Step-Up-Token': stepUpToken, // from POST /auth/step-up, valid 5 minutes
  },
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

| Status | `code` | Cause |
|---|---|---|
| `403` | `RBAC_ROLE_FORBIDDEN` | Not an administrator |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without `admin:report:export` |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Missing or wrong step-up token: ask for the code and retry once |
| `422` | `VALIDATION_ERROR` | Missing/bad `reportType` |
