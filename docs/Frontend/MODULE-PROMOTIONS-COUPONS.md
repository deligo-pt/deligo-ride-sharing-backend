# Promotions and Coupons

## Navigation

- Module Purpose
- Panels That Use This Module
- Promo Code Fields
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Fare and Pricing, Ride Management, Notifications, Common Workflows.

## Module Purpose

Promotions and Coupons lets Admins create promo codes and lets Customers check and use them when booking a ride.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Validate a promo code. Apply it in the fare estimate and the ride request. |
| Admin Panel | Create, list, activate and deactivate promo codes. |
| Super Admin Panel | Everything the Admin Panel can do. |

## Promo Code Fields

| Field | Description |
|---|---|
| `id` | Promo code id. |
| `code` | The code, upper-case. |
| `discountType` | `FLAT` or `PERCENTAGE`. |
| `discountValue` | The amount, or the percentage. |
| `maxDiscountCap` | Upper limit of a percentage discount. `null` when not set. |
| `minRideValue` | Minimum fare for the code to apply. |
| `maxGlobalUses` | Total allowed uses. |
| `currentUses` | Uses so far. |
| `validFrom`, `validUntil` | Validity window. |
| `isActive` | On or off. |
| `isDeleted`, `deletedAt`, `createdAt` | Record fields. |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Validate a promo code | POST | `/api/v1/promotions/validate` | Customer Panel |
| Create a promo code | POST | `/api/v1/promotions` | Admin Panel, Super Admin Panel |
| List promo codes | GET | `/api/v1/promotions` | Admin Panel, Super Admin Panel |
| Activate / deactivate a promo code | PATCH | `/api/v1/promotions/:id` | Admin Panel, Super Admin Panel |

## API Reference

### Validate a promo code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/promotions/validate` |
| **Purpose** | Lets the Customer check a promo code against a fare and see the discount before booking. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Promotions › Validate a promo code |

Checks a promo code against a fare for this Customer. Create a code first in the Admin panel (*Create promo code*).

**Request body**

```json
{
  "code": "WELCOME10",
  "estimatedFare": 9.03
}
```

- `code` is trimmed and upper-cased by the server.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `code` | string | Yes | Not empty. Trimmed and upper-cased by the backend. |
| `estimatedFare` | number | Yes | Greater than 0. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promo code validated successfully",
  "data": {
    "discountAmount": 0.88,
    "finalEstimatedFare": 7.87,
    "promoCodeId": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid, inactive, expired, exhausted or already-used code; fare below the minimum ride value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The code must exist, be active, be inside its `validFrom` / `validUntil` window, and have uses left (`currentUses` below `maxGlobalUses`). Otherwise `400 BAD_REQUEST` with the reason in `message`.
- `estimatedFare` must reach the code's `minRideValue`, otherwise `400`.
- Each Customer can use a code once: a code the Customer already redeemed answers `400`.
- Discount: `FLAT` gives `discountValue`; `PERCENTAGE` gives that percentage of the fare, limited by `maxDiscountCap` when set. The discount is never more than the fare.

**Side effects**

- None. Validation does not reserve or use the code; the code is redeemed when a ride is requested with it.

**Frontend integration notes (recommendations)**

- Use it for a "Apply" button on the booking screen, then call *Estimate fare* with the same `promoCode` so the estimate applies it.
- Show the `message` of a `400` to the user; the texts are written for end users but are in English only.

Related Documentation: API Error Handling.

### Create a promo code

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/promotions` |
| **Purpose** | Creates a discount code that Customers can apply to rides. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Promotions › Create a promo code |

Creates a promo code. Required: `code` (stored upper-case), `discountType` (`FLAT` or `PERCENTAGE`), `discountValue`, `maxGlobalUses`, `validFrom` and `validUntil` (after `validFrom`). Optional: `maxDiscountCap` (`PERCENTAGE` only), `minRideValue` (default 0) and `isActive` (default `true`). Nothing is generated by the server. A duplicate code returns `409`.

**Request body**

```json
{
  "code": "WELCOME10",
  "discountType": "PERCENTAGE",
  "discountValue": 10,
  "maxDiscountCap": 5,
  "minRideValue": 3,
  "maxGlobalUses": 100,
  "validFrom": "2026-12-04T00:00:00Z",
  "validUntil": "2027-01-04T00:00:00Z",
  "isActive": true
}
```

- `discountType`: FLAT | PERCENTAGE. `maxDiscountCap` is only allowed for PERCENTAGE.
- `validUntil` must be after `validFrom`. `code` is upper-cased.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `code` | string | Yes | Not empty. Stored upper-case, trimmed. Must be unique. |
| `discountType` | enum | Yes | `FLAT` or `PERCENTAGE`. |
| `discountValue` | number | Yes | Greater than 0. For `PERCENTAGE` it is a percentage; the backend does not limit it to 100. |
| `maxDiscountCap` | number | No | Greater than 0. Allowed only with `PERCENTAGE`. |
| `minRideValue` | number | No | 0 or more. Default 0. |
| `maxGlobalUses` | integer | Yes | 1 or more. Total uses across all customers. |
| `validFrom` | ISO 8601 datetime (UTC, `Z`) | Yes | Start of validity. |
| `validUntil` | ISO 8601 datetime (UTC, `Z`) | Yes | Must be after `validFrom`. |
| `isActive` | boolean | No | Default `true`. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Promo code created successfully",
  "data": {
    "promoCode": {
      "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
      "code": "WELCOME10",
      "discountType": "PERCENTAGE",
      "discountValue": 10,
      "maxDiscountCap": 5,
      "minRideValue": 3,
      "maxGlobalUses": 100,
      "validFrom": "...",
      "validUntil": "...",
      "isActive": true
    }
  }
}
```

Promo responses also carry the other columns of the record: `currentUses` (how many times the code has been used so far, `0` for a new code), `isDeleted`, `deletedAt` and `createdAt`. The example above shows only some of them. `POST /promotions` and `GET /promotions` return them in the same way.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 409 | `CONFLICT` | The code already exists. |
| 422 | `VALIDATION_ERROR` | Date order, cap on a FLAT discount, non-positive value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- `validUntil` after `validFrom`, and `maxDiscountCap` only for `PERCENTAGE`, are cross-field rules checked by the backend (`422`).
- A `PERCENTAGE` value above 100 is accepted by the validation. Validate 1 to 100 in the form (recommendation); the discount is capped by the fare anyway.

**Business rules (backend)**

- A duplicate `code` answers `409 CONFLICT`.
- `currentUses` starts at 0 and is increased when a ride redeems the code, and decreased when that ride is cancelled.

**Side effects**

- Creates the promo code. No notification is sent to Customers; announce a promotion with *Broadcast a notification* if needed.

**Frontend integration notes (recommendations)**

- Convert date pickers to UTC ISO strings ending in `Z`.
- Upper-case the code in the input to match what the server stores.

Related Documentation: API Error Handling.

### List promo codes

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/promotions` |
| **Purpose** | Shows all promo codes with their usage, for the Admin promotions screen. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Promotions › List promo codes |

Paginated promo codes.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `page` | integer | No | 1 or more. Default 1. |
| `limit` | integer | No | 1 to 100. Default 20. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promotions retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "promotions": [
      {
        "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
        "code": "WELCOME10",
        "isActive": true
      }
    ]
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Newest first. Pagination is in `meta`. There is no search or status filter.

**Frontend integration notes (recommendations)**

- Compute "expired" and "exhausted" labels in the client from `validUntil`, `currentUses` and `maxGlobalUses`.

Related Documentation: API Error Handling.

### Activate / deactivate a promo code

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/promotions/:id` |
| **Purpose** | Turns a promo code on or off. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the promo code id (UUID). The route validates the format (`422` otherwise). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Promotions › Activate / deactivate a promo code |

Turns a promo code (`promoId`) on or off. This is the only field that can be changed after creation.

**Request body**

```json
{
  "isActive": false
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `isActive` | boolean | Yes | `true` to activate, `false` to deactivate. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Promotion updated successfully",
  "data": {
    "id": "c7d8e9f0-a1b2-4c3d-8e5f-60718293a4b5",
    "code": "WELCOME10",
    "isActive": false
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such promo code. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only `isActive` can be changed after creation. Other fields cannot be edited; create a new code instead.
- An unknown id answers `404`.
- Deactivating stops new redemptions. A ride that already redeemed the code keeps its discount.

**Frontend integration notes (recommendations)**

- Use a toggle with optimistic UI and revert on error.

Related Documentation: API Error Handling.

## How a Promo Code Flows Through a Booking

| Step | Call | What happens to the code |
|---|---|---|
| 1 | Validate a promo code | Checked only. Nothing is used. |
| 2 | Estimate fare with `promoCode` | The discount is included in `grandTotal`. An unusable code is ignored without an error. |
| 3 | Request a ride with the same `promoCode` | The code is redeemed for the ride. A mismatch with the estimate is `400 ESTIMATED_FARE_MISMATCH`. |
| 4 | Complete the ride | The discount is recalculated on the final fare. |
| 5 | Cancel the ride | The redemption is released and the code's `currentUses` goes down by one. |

## Related Modules

- Fare and Pricing: where the discount is applied.
- Ride Management: where the code is redeemed and released.
- Notifications: broadcast a promotion message.

## Frontend Implementation Notes

- Validate first, then estimate, then request: use the same code string in all three.
- Amounts in the validate response are numbers.
- There is no API to delete a promo code or to list who used it.
