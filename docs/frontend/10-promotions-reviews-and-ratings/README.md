# 10 — Promotions, Reviews and Ratings

This folder covers promo code creation/validation, Admin promotion management, and post-ride reviews
and ratings for Customers and Drivers.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: promotions](customer-app-promotions.md) | Validate/apply a promo before booking |
| [Customer app: reviews](customer-app-reviews.md) | Review a completed ride, read reviews about me |
| [Driver app: reviews](driver-app-reviews.md) | Review a customer, read reviews about me |
| [Admin panel: promotions](admin-panel-promotions.md) | Create/list/activate/deactivate promo codes |
| [Shared: promo and review rules](shared-promo-and-review-rules.md) | Discount math, usage rules, rating rules |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/promotions` | Admin with `admin:promotion:manage` |
| GET | `/api/v1/promotions` | Admin with `admin:promotion:view` |
| POST | `/api/v1/promotions/validate` | Customer |
| PATCH | `/api/v1/promotions/:id` | Admin with `admin:promotion:manage` |
| POST | `/api/v1/reviews` | Any route-level; service allows Customer/Driver |
| GET | `/api/v1/reviews/me` | Any |

## 3. Promo object

A promo code has:

`id`, `code`, `discountType` (`FLAT`/`PERCENTAGE`), `discountValue`, `maxDiscountCap` (percentage
only), `minRideValue`, `maxGlobalUses`, `currentUses`, `validFrom`, `validUntil`, `isActive`,
`createdAt`, `updatedAt`.

## 4. Review object

A review has `id`, `rideId`, `authorId`, `targetId`, `rating` (1–5), `comment`, `createdAt`,
`updatedAt`, plus `author`/`target` summaries and the ride summary on `GET /reviews/me`.

## 5. Important rules

- A promo is validated against an `estimatedFare`; the estimate and request must use the same code.
- A customer can redeem a promo once.
- A completed ride can be reviewed once per author.
- Only `CUSTOMER` and `DRIVER` roles can submit a review, even though the route authenticates any role.
- Ratings update the target's average and total review count.
