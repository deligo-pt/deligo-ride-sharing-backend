# Admin Panel: Finance and Pricing

> User wallets (reward balances in EUR) and the referral program are covered in
> [16 — Referrals and wallet](../16-referrals-and-wallet/README.md). The ledger below is about rides.

## 1. Financial ledger

### `GET /api/v1/finances/ledger`

Permission: `admin:wallet-ledger:view`.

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
- `driverEarnings` here is an estimate: fare - commission. What a Driver is really owed comes from the
  earning policies: see [21 - Driver Earnings & Payouts](../21-driver-earnings-and-payouts/README.md).
- `startDate`/`endDate` filter `createdAt`.

This differs from the dashboard's hard-coded 20% commission. Label the screens clearly or use one
source.

## 2. Pricing rules

### `GET /api/v1/pricing`

Admin only. Permission: `admin:pricing-config:view`.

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

Permission `admin:pricing-config:manage`, and a step-up token with scope
`GLOBAL_PRICING_CONFIG_CHANGE` in `X-Step-Up-Token`
([step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).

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

- Show currency consistently (wallets are in EUR).
- Warn that `adminFeePercentage` changes future ledger calculations, not historical rides.
- Do not use the analytics commission as the ledger commission; they are different calculations.
- Round only for display; the server returns 2-decimal numbers.

## 4. Errors

| Status | `code` | Cause |
|---|---|---|
| `403` | `RBAC_ROLE_FORBIDDEN` | Not an administrator |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without the permission above |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | `PATCH` without a valid step-up token |
| `404` | `NOT_FOUND` | Pricing rule missing |
| `422` | `VALIDATION_ERROR` | Bad vehicle type/value |
