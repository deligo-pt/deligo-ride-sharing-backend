# Admin Panel: Promotions

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## Permissions

| Endpoint | Permission |
|---|---|
| `GET /promotions` | `admin:promotion:view` |
| `POST /promotions` | `admin:promotion:manage` |
| `PATCH /promotions/:id` | `admin:promotion:manage` |

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

## 1. Create a promo code

### `POST /api/v1/promotions`

```json
{
  "code": "WELCOME20",
  "discountType": "PERCENTAGE",
  "discountValue": 20,
  "maxDiscountCap": 10,
  "minRideValue": 5,
  "maxGlobalUses": 1000,
  "validFrom": "2026-12-01T00:00:00Z",
  "validUntil": "2027-01-01T00:00:00Z",
  "isActive": true
}
```

| Field | Rule |
|---|---|
| `code` | Required, uppercased/trimmed, unique |
| `discountType` | `FLAT` or `PERCENTAGE` |
| `discountValue` | Positive number |
| `maxDiscountCap` | Optional positive; percentage only |
| `minRideValue` | Non-negative, default 0 |
| `maxGlobalUses` | Positive integer |
| `validFrom`, `validUntil` | ISO datetime; until after from |
| `isActive` | Optional, default true |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Promo code created successfully",
  "data": {
    "promoCode": {
      "id": "p1...",
      "code": "WELCOME20",
      "discountType": "PERCENTAGE",
      "discountValue": 20,
      "maxDiscountCap": 10,
      "minRideValue": 5,
      "maxGlobalUses": 1000,
      "currentUses": 0,
      "validFrom": "2026-12-01T00:00:00.000Z",
      "validUntil": "2027-01-01T00:00:00.000Z",
      "isActive": true
    }
  }
}
```

## 2. List promotions

### `GET /api/v1/promotions`

Query: `page?`, `limit?` (max 100).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promotions retrieved successfully",
  "data": { "promotions": [] },
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPage": 1 }
}
```

Ordered newest first.

## 3. Activate/deactivate

### `PATCH /api/v1/promotions/:id`

```json
{ "isActive": false }
```

There is **no** full-edit endpoint in the mounted router. This route only changes `isActive`.
`200` returns the updated promo code. `404` if missing.

## 4. Rules

- `FLAT` with `maxDiscountCap` is `422`.
- `validUntil` must be after `validFrom`.
- A code is unusable outside its dates, when inactive, or when `currentUses >= maxGlobalUses`.
- A customer can redeem once.
- Deleting is not supported; deactivate.

## 5. Errors

| Status | Cause |
|---|---|
| `409` | Duplicate code (Prisma unique conflict) |
| `404` | Promo id missing |
| `422` | Bad type/value/date/cap |
| `403` | Non-Admin (`RBAC_ROLE_FORBIDDEN`) or `ADMIN` without the permission (`RBAC_PERMISSION_DENIED`) |
