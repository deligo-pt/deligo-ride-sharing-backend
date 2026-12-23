# Customer App: Promotions

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Validate a promo

### `POST /api/v1/promotions/validate`

Customer only.

```json
{
  "code": "WELCOME20",
  "estimatedFare": 12.5
}
```

`code` is trimmed/uppercased. `estimatedFare` must be positive.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promo code validated successfully",
  "data": {
    "discountAmount": 2.5,
    "finalEstimatedFare": 10,
    "promoCodeId": "p1..."
  }
}
```

The response does **not** return the full promo object. Use `discountAmount` and
`finalEstimatedFare` for the checkout summary.

## 2. Apply it to a fare estimate

Pass the same `promoCode` to `POST /api/v1/rides/estimate`. The estimate returns the promo code and
discount in the fare breakdown. Then pass the same code and the matching `grandTotal` to
`POST /api/v1/rides/request`.

The server checks:

1. the promo exists, is active and within its date window;
2. the global usage limit is not reached;
3. the fare meets `minRideValue`;
4. the customer has not redeemed it before;
5. the code matches the latest estimate;
6. the estimate's zone surcharges match the request route.

## 3. Redemption

Redemption happens inside `POST /api/v1/rides/request`, not in `/promotions/validate`. If the request
fails, nothing is redeemed. If the ride is cancelled, the redemption is released.

## 4. Errors

| Status | Cause | UI |
|---|---|---|
| `400` `Invalid or inactive promo code` | Unknown/inactive/outside dates | Show invalid |
| `400` `This promo code is no longer available` | Global uses exhausted | Show exhausted |
| `400` `You have already used this promo code` | Per-customer limit | Hide/disable |
| `400` `Your estimated fare does not meet the minimum required...` | Below `minRideValue` | Show minimum |
| `400 ESTIMATED_FARE_MISMATCH` | Request fare/promo differs from estimate | Request a new estimate |
| `401` / `403` | Auth/role | Refresh or hide |
| `422` | Bad body | Map fields |
| `429` | Rate limit | Wait |

## 5. UI rules

- Validate on "Apply", not on every keystroke.
- Show the discount and final fare, not only "valid".
- If the customer changes the pickup/drop-off, request a new estimate and revalidate.
- Do not let the customer edit `estimatedFare` to fit a promo.
