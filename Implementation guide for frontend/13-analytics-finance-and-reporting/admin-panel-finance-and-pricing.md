# Admin Panel: Finance and Pricing

## 1. Financial ledger

### `GET /api/v1/finances/ledger`

Query: `startDate?`, `endDate?` (ISO datetime).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Financial ledger retrieved successfully",
  "data": {
    "totalRevenue": 1540.5,
    "platformCommission": 308.1,
    "driverEarnings": 1232.4,
    "totalCompletedRides": 120
  }
}
```

- Only completed rides.
- Commission uses each ride's `vehicleType` pricing rule `adminFeePercentage`; fallback 20% if no
  rule.
- Driver earnings = fare - commission.
- `startDate`/`endDate` filter `createdAt`.

This differs from the dashboard's hard-coded 20% commission. Label the screens clearly or use one
source.

## 2. Pricing rules

### `GET /api/v1/pricing`

Admin only.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pricing rules retrieved successfully",
  "data": [
    {
      "id": "pr1...",
      "vehicleType": "Sedan",
      "baseFare": 2.5,
      "perKmRate": 1,
      "perMinRate": 0.2,
      "surgeMultiplier": 1,
      "adminFeePercentage": 20,
      "updatedAt": "2026-12-10T09:00:00.000Z"
    }
  ]
}
```

Sorted by `vehicleType` ascending.

### `PATCH /api/v1/pricing/:vehicleType`

`vehicleType` must be an exact enum value: `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`,
`PickupTruck`.

```json
{
  "baseFare": 2.75,
  "perKmRate": 1.1,
  "perMinRate": 0.22,
  "surgeMultiplier": 1.2,
  "adminFeePercentage": 18
}
```

| Field | Rule |
|---|---|
| `baseFare` | ≥ 0 |
| `perKmRate` | ≥ 0 |
| `perMinRate` | ≥ 0 |
| `surgeMultiplier` | 1–10 |
| `adminFeePercentage` | 0–100 |

All optional. `200` returns the updated rule. `404` if no rule for that vehicle type.

## 3. UI rules

- Show currency consistently (seed uses USD).
- Warn that `adminFeePercentage` changes future ledger calculations, not historical rides.
- Do not use the analytics commission as the ledger commission; they are different calculations.
- Round only for display; the server returns 2-decimal numbers.

## 4. Errors

| Status | Cause |
|---|---|
| `403` | Non-Admin |
| `404` | Pricing rule missing |
| `422` | Bad vehicle type/value |
