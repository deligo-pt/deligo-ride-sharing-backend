# Fare and Pricing

## Navigation

- Module Purpose
- Panels That Use This Module
- How a Fare Is Calculated
- API Index and API Reference
- Known Behaviours, Related Modules and Frontend Implementation Notes

Related Documentation: Ride Management, Promotions and Coupons, Finance and Ledger, Common Workflows.

## Module Purpose

Fare and Pricing explains how the price of a ride is estimated and finally billed, and lets Admins edit the pricing rules per vehicle type.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Estimate the fare for a trip before booking. |
| Admin Panel | List and edit the pricing rules. |
| Super Admin Panel | Everything the Admin Panel can do. |
| Driver Panel | Sees the final fare in the response of *Update ride status* when completing a ride (see Ride Management). |

## How a Fare Is Calculated

The same engine produces the estimate and the final fare. For each vehicle type:

| Step | Field in the response | Rule |
|---|---|---|
| 1 | `baseFare` | The rule's `baseFare`. |
| 2 | `distanceFare` | `distanceKm` multiplied by the rule's `perKmRate`. |
| 3 | `timeFare` | Minutes multiplied by the rule's `perMinRate`. At completion, waiting minutes are added to the minutes. |
| 4 | `subtotal` | Sum of steps 1 to 3. |
| 5 | `surgeAmount` | `subtotal` multiplied by (`surgeMultiplier` minus 1). The multiplier is always 1 today. |
| 6 | `zoneSurchargeTotal` | Sum of surcharge zones that contain the pickup or the dropoff. |
| 7 | `serviceFee` | Flat 0.5. |
| 8 | `taxAmount` | 5 percent of (`subtotal` + `surgeAmount` + tolls + `zoneSurchargeTotal` + `serviceFee`). |
| 9 | `discountAmount` | The promo discount, only when the total reaches the promo's minimum ride value. |
| 10 | `grandTotal` | Total before discount minus the discount, never below 0. |

All amounts are rounded to 2 decimals. `vehicleClass` in the response is derived from the vehicle type:

| Vehicle type | `vehicleClass` |
|---|---|
| `Hatchback`, `Micro`, `Motorcycle` | `ECONOMY` |
| `Sedan`, `PickupTruck` | `COMFORT` |
| `SUV` | `PREMIUM` |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Estimate fare | POST | `/api/v1/rides/estimate` | Customer Panel |
| List pricing rules | GET | `/api/v1/pricing` | Admin Panel, Super Admin Panel |
| Update a pricing rule | PATCH | `/api/v1/pricing/:vehicleType` | Admin Panel, Super Admin Panel |

## API Reference

### Estimate fare

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/estimate` |
| **Purpose** | Returns the price of the trip for one or all vehicle types, before the Customer books. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Booking a ride › Estimate fare |

Returns one fare breakdown per vehicle type (or only the requested `vehicleType`). Rate limited to 10 requests per minute.

**The estimate is cached per customer for 5 minutes.** *Request a ride* checks the request against this cached estimate:

- The cache holds one slot per customer. Each new estimate replaces the whole cache. An estimate for one `vehicleType` therefore makes every other vehicle type unavailable for *Request a ride* until you estimate again.
- `estimatedFare` in the request must match the cached `grandTotal` of the same `vehicleType` within 0.01.
- Re-estimate for the vehicle type the customer chose, then request the ride within 5 minutes. After 5 minutes, or with a different vehicle type, the request fails with `400 ESTIMATED_FARE_MISMATCH`.

`vehicleClass` is derived from the vehicle type:

| Vehicle type | `vehicleClass` |
|---|---|
| `Hatchback` | `ECONOMY` |
| `Micro` | `ECONOMY` |
| `Motorcycle` | `ECONOMY` |
| `Sedan` | `COMFORT` |
| `PickupTruck` | `COMFORT` |
| `SUV` | `PREMIUM` |

**Request body**

```json
{
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffLat": 38.7742,
  "dropoffLng": -9.1342,
  "vehicleType": "Sedan"
}
```

- `promoCode` (string, optional) applies a promo to the estimate. A code that is invalid, inactive, expired, exhausted, already used by this customer, or whose minimum ride value the fare does not reach is **silently ignored**: there is no error, no discount, and `promoCode` in the response is `null`. Check the code with Validate a promo code (see Promotions and Coupons) first. If you then send the same code to *Request a ride*, the request is refused (`400 BAD_REQUEST` when the code itself is unusable, `400 ESTIMATED_FARE_MISMATCH` when the code is valid but the estimate did not apply it).
- `stops` (array, max 5) of `{ address, lat, lng }`.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `pickupLat`, `pickupLng` | number | Yes | Latitude -90..90, longitude -180..180. |
| `dropoffLat`, `dropoffLng` | number | Yes | Same ranges. |
| `vehicleType` | enum | No | `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle` or `PickupTruck`. Omit to get every vehicle type that has a pricing rule. |
| `promoCode` | string | No | Applied only if usable (see business rules). |
| `stops` | array | No | At most 5 items of `{ address, lat, lng }`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Fare estimates retrieved successfully",
  "data": [
    {
      "vehicleType": "Sedan",
      "vehicleClass": "COMFORT",
      "distanceKm": 6.1,
      "estimatedDurationMinutes": 14,
      "surgeMultiplier": 1,
      "baseFare": 2.5,
      "distanceFare": 4.2,
      "timeFare": 1.4,
      "subtotal": 8.1,
      "surgeAmount": 0,
      "serviceFee": 0.5,
      "taxAmount": 0.43,
      "zoneSurcharges": [],
      "zoneSurchargeTotal": 0,
      "promoCode": null,
      "discountAmount": 0,
      "grandTotal": 9.03
    }
  ]
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 429 | `RATE_LIMIT_EXCEEDED` | More than 10 ride requests/estimates per minute. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Validation rules (backend)**

- Coordinates, the `vehicleType` enum and the 5-stop maximum are validated by the backend (`422 VALIDATION_ERROR`).

**Business rules (backend)**

- Distance and duration come from the route provider (pickup, stops, dropoff), not from a straight line.
- Fare formula per vehicle type, using that type's pricing rule: `baseFare + distanceKm x perKmRate + minutes x perMinRate` is the `subtotal`. The `surgeMultiplier` in the response is always `1` and `surgeAmount` is `0` (see Known behaviours below). Then zone surcharges are added, a flat `serviceFee` of 0.5 is added, and `taxAmount` is 5 percent of (fare plus service fee). A valid promo is subtracted last.
- Zone surcharges: every active `SURCHARGE` zone that contains the pickup or the dropoff is added once.
- The result is cached for 5 minutes in one slot per Customer, replacing the previous estimate. *Request a ride* compares against this cache.
- An unusable promo code (invalid, inactive, expired, exhausted, already used by this Customer, or below the minimum ride value) is ignored without an error; the response then has `promoCode: null`.

**Side effects**

- Stores the estimate list in the cache for the Customer (5 minutes).

**Frontend integration notes (recommendations)**

- Show `grandTotal` as the price. Keep the whole chosen item to send `estimatedFare` unchanged to *Request a ride*.
- When the user changes the route, vehicle type or promo, estimate again; the old estimate is replaced.
- Rate limit: 10 estimate or ride requests per minute per user; debounce route edits.
- The response has no currency field. Show the currency configured in your app and confirm it with the backend team (Needs backend confirmation: receipts and CSV exports label amounts `$` / USD).

Related Documentation: API Error Handling.

### List pricing rules

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/pricing` |
| **Purpose** | Shows the fare rule of every vehicle type so an Admin can review and edit them. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › List pricing rules |

The fare rules per vehicle type.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pricing rules retrieved successfully",
  "data": [
    {
      "id": "<uuid>",
      "vehicleType": "Sedan",
      "baseFare": 2.5,
      "perKmRate": 0.7,
      "perMinRate": 0.15,
      "surgeMultiplier": 1,
      "adminFeePercentage": 20,
      "updatedAt": "2026-12-01T00:00:00.000Z"
    }
  ]
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- One rule per `vehicleType`. The list is ordered by `vehicleType`.
- `adminFeePercentage` is used by the finance ledger to split revenue into platform commission and driver earnings (see Finance and Ledger).

**Frontend integration notes (recommendations)**

- Render one editable row per vehicle type and send only the fields the Admin changed.

Related Documentation: API Error Handling.

### Update a pricing rule

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/pricing/:vehicleType` |
| **Purpose** | Changes the base fare, rates or platform fee of one vehicle type. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `vehicleType` - one of `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle`, `PickupTruck`. Any other value is `422`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Analytics, finance and pricing › Update a pricing rule |

Changes the fare rule of one vehicle type (`vehicleType`). Affects every new estimate. Test only against a local database.

**Request body**

```json
{
  "baseFare": 2.5,
  "perKmRate": 0.7,
  "perMinRate": 0.15,
  "surgeMultiplier": 1,
  "adminFeePercentage": 15
}
```

- All fields optional. `surgeMultiplier` 1-10, `adminFeePercentage` 0-100, others >= 0.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `baseFare` | number | No | 0 or more. |
| `perKmRate` | number | No | 0 or more. |
| `perMinRate` | number | No | 0 or more. |
| `surgeMultiplier` | number | No | 1 to 10. Stored, but not applied to fares (see Known behaviours below). |
| `adminFeePercentage` | number | No | 0 to 100. Used by the finance ledger. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pricing rule updated successfully",
  "data": {
    "id": "<uuid>",
    "vehicleType": "Sedan",
    "baseFare": 2.5,
    "perKmRate": 0.7,
    "perMinRate": 0.15,
    "surgeMultiplier": 1,
    "adminFeePercentage": 15,
    "updatedAt": "2026-12-03T10:00:00.000Z"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No pricing rule for that vehicle type. |
| 422 | `VALIDATION_ERROR` | Unknown vehicle type or value out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- An empty body `{}` passes validation; nothing changes.

**Business rules (backend)**

- Takes effect for every new estimate and for the final fare of rides completed after the change. A ride keeps the `estimatedFare` it was booked with.
- The rule must already exist for the vehicle type, otherwise `404`. There is no endpoint to create a rule.

**Side effects**

- Updates the pricing rule row (`updatedAt` changes). No notification is sent.

**Frontend integration notes (recommendations)**

- Ask for confirmation: a change affects live pricing immediately.
- Do not offer `surgeMultiplier` as a working feature until the backend applies it.

Related Documentation: API Error Handling.

## Known Behaviours

- **Surge pricing is not applied.** Both the estimate and the final fare call the engine with a surge multiplier of 1. The `surgeMultiplier` stored in a pricing rule can be edited but does not change any fare today. Needs backend confirmation before building a surge feature.
- **The estimate cache holds one slot per Customer.** An estimate for a single `vehicleType` removes the estimates of the other types, so *Request a ride* for another type fails until the Customer estimates again.
- **The service fee and tax are constants in the backend** (0.5 and 5 percent), not part of the pricing rules, and cannot be edited through the API.
- **No currency is returned.** Receipts and the CSV export label amounts in `$` / USD. Needs backend confirmation.
- **`RESTRICTED` zones** exist in the data model, but no API or fare rule in the code reads them. Only `SURCHARGE` zones affect fares. There is no API to manage zones.

## Related Modules

- Ride Management: the ride request that must match the estimate.
- Promotions and Coupons: promo codes applied in the estimate.
- Finance and Ledger: uses `adminFeePercentage`.

## Frontend Implementation Notes

- Show only values the API returns; do not recompute the fare in the client.
- Estimate first, then request within 5 minutes, using the `grandTotal` of the same vehicle type.
- Parse `estimatedFare` and `finalFare` carefully: the ride object returns decimal columns as strings, while the fare breakdown returns numbers.
