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

## 2. Pricing configurations

Pricing is managed as **versioned configurations**, not one editable rule per vehicle type. The old
`GET /api/v1/pricing` and `PATCH /api/v1/pricing/:vehicleType` routes do not exist. Request bodies,
responses and error codes are in
[18 — Fare calculation and pricing](../18-fare-calculation-and-pricing/README.md#4-admin-pricing-configuration).

All routes are Admin only.

| Method | Path | Permission | Step-up |
|---|---|---|---|
| POST | `/api/v1/admin/pricing/configs` | `admin:pricing-config:manage` | yes |
| GET | `/api/v1/admin/pricing/configs` | `admin:pricing-config:view` | no |
| GET | `/api/v1/admin/pricing/configs/:configId` | `admin:pricing-config:view` | no |
| PATCH | `/api/v1/admin/pricing/configs/:configId` | `admin:pricing-config:manage` | yes |
| POST | `/api/v1/admin/pricing/configs/:configId/activate` | `admin:pricing-config:approve` | yes |
| POST | `/api/v1/admin/pricing/configs/:configId/deactivate` | `admin:pricing-config:manage` | yes |
| GET | `/api/v1/admin/pricing/history` | `admin:pricing-config:view` | no |
| GET | `/api/v1/admin/pricing/monitoring` | `admin:pricing-config:view` | no |

Step-up means an `X-Step-Up-Token` with scope `GLOBAL_PRICING_CONFIG_CHANGE`, required when the server enforces step-up
([step-up](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).

- A new configuration is a `DRAFT`, and only a `DRAFT` can be edited.
- Activation answers `202`: a second administrator has to approve it.
- Fields are `vehicleCategory`, `pricePerKm`, `pricePerMinute` and so on. There is no
  `adminFeePercentage`.

## 3. UI rules

- Show currency consistently (wallets are in EUR).
- The ledger commission still reads the older per-vehicle `adminFeePercentage` rules. No API edits
  them, and pricing configurations do not change them.
- Do not use the analytics commission as the ledger commission; they are different calculations.
- Round only for display; the server returns 2-decimal numbers.

## 4. Errors

| Status | `code` | Cause |
|---|---|---|
| `403` | `RBAC_ROLE_FORBIDDEN` | Not an administrator |
| `403` | `RBAC_PERMISSION_DENIED` | `ADMIN` without the permission above |
| `403` | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | Missing or invalid step-up token |
| `404` | `PRICING_CONFIG_NOT_FOUND` | No such configuration |
| `409` | `PRICING_CONFIG_NOT_EDITABLE` | Editing a configuration that is not a `DRAFT` |
| `422` | `VALIDATION_ERROR` | Bad body or query |
