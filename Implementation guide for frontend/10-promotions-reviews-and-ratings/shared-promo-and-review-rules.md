# Shared: Promo and Review Rules

## 1. Promo availability

A promo is unavailable when:

| Condition | Message |
|---|---|
| Missing/inactive | `Invalid or inactive promo code` |
| Before `validFrom` or after `validUntil` | `This promo code has expired` |
| `currentUses >= maxGlobalUses` | `This promo code has reached its usage limit` |
| Customer already redeemed | `You have already used this promo code` |
| Fare below `minRideValue` | `Your estimated fare does not meet the minimum required for this promo code` |

## 2. Discount formula

```text
FLAT:
  discount = discountValue

PERCENTAGE:
  raw = fare * (discountValue / 100)
  discount = min(raw, maxDiscountCap ?? raw)

final discount = round(min(discount, fare), 2)
```

`maxDiscountCap` is rejected for `FLAT`. A discount never exceeds the fare; `grandTotal` is never
negative.

## 3. Where the formula is used

The same `calculatePromoDiscount` is used by:

- `POST /promotions/validate`;
- fare estimates;
- final fare calculation.

The client must not implement a different formula.

## 4. Redemption

- Redemption occurs in the ride request transaction, not in validate.
- The promo row is row-locked and `currentUses` increments conditionally.
- Per-customer usage is checked after the increment inside the transaction.
- A cancelled ride deletes the usage and decrements `currentUses`.
- A failed request does not redeem.

## 5. Estimate/request consistency

The request must send the same `promoCode` and the matching `grandTotal` from the latest estimate.
The server also rechecks zone surcharges. A mismatch is `400 ESTIMATED_FARE_MISMATCH`.

## 6. Review rules

| Rule | Detail |
|---|---|
| Role | `CUSTOMER` or `DRIVER` |
| Ride | Must be `COMPLETED` |
| Participant | Author must be the ride's customer or assigned Driver |
| Target | The other participant |
| Duplicate | One per author per ride |
| Rating | Integer 1–5 |
| Comment | Optional, max 500 |
| Effect | Recalculates target average/count |

Customer reviews target the Driver; Driver reviews target the Customer. Only the target sees the
review in `GET /reviews/me`.

## 7. No edit/delete

There is no review update/delete endpoint. If a review is abusive, use support/Admin moderation
outside these routes.

## 8. UI rules

- Validate promo once on Apply; revalidate after changing route/fare.
- Show the final fare and discount.
- Do not allow duplicate reviews.
- After submission, replace/refresh the review list.
- Display the server-provided average rating.
