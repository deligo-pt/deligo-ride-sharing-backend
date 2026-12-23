# Part 18 (Part 16) – Fare Calculation & Pricing (Frontend Integration Guide)

Base path: `/api/v1`. All routes require `Authorization: Bearer <accessToken>` and the appropriate
portal: Customer app (`CUSTOMER`), Driver app (`DRIVER`), Operator panel (`TVDE_OPERATOR`,
`FLEET_MANAGER`) or Admin panel (`ADMIN` / `SUPER_ADMIN`). Branch on HTTP status + `code`, never on
`message`.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Customer app | `POST /pricing/estimate` | Calculate and persist a FareQuote before booking |
| Customer app | `GET /pricing/quotes/:quoteId` | Read own quote (may be `ACTIVE`, `ACCEPTED`, `EXPIRED`) |
| Customer app | `POST /pricing/quotes/:quoteId/accept` | Accept own active quote |
| Customer app | `POST /rides` or `POST /rides/request` with `quoteId` (or legacy `estimatedFare`) | Consume quote during booking |
| Customer app | `GET /rides/:rideId/fare` | Read final fare breakdown and authorized adjustments |
| Driver app | `GET /rides/:rideId/fare` | Read assigned Ride final fare breakdown |
| Operator panel | `GET /operator/rides/:rideId/fare` | Read own Operator Ride fare |
| Fleet Manager | `GET /fleet-manager/rides/:rideId/fare` | Needs active approved membership + `DRIVER_VIEW`; `X-Operator-Id` when multi-Operator |
| Admin panel | `GET /admin/pricing/configs` (+ CRUD/activate/deactivate/history/monitoring) | Manage versioned pricing configurations |
| Admin panel | `POST /admin/approvals/:approvalId/approve` | Second administrator approves pricing activation |
| Admin panel | `POST /admin/rides/:rideId/fare-adjustments` (+ list/get) | Record/read authorized fare adjustments |
| Admin panel | `GET /admin/rides/:rideId/fare` | Read any Ride fare |

## 2. Customer estimate & FareQuote

### Request `POST /api/v1/pricing/estimate` (201)

```json
{
  "pickup": { "lat": 38.7742, "lng": -9.1342, "address": "Aeroporto de Lisboa" },
  "destination": { "lat": 38.7678, "lng": -9.099, "address": "Gare do Oriente" },
  "vehicleType": "Sedan",
  "serviceType": "STANDARD",
  "serviceAreaId": null,
  "promoCode": "WELCOME20",
  "stops": [{ "lat": 38.77, "lng": -9.12, "address": "Optional stop" }]
}
```

Flat fields are also accepted: `pickupLat`, `pickupLng`, `pickupAddress`, `dropoffLat`,
`dropoffLng`, `dropoffAddress`. `vehicleType` is optional (returns quotes for all applicable active
configurations when omitted). `stops` max 5. Active customer account required.

### Response (201)

```json
{
  "success": true,
  "message": "Fare estimate calculated successfully",
  "data": {
    "quotes": [
      {
        "id": "uuid",
        "customerId": "customer-profile-id",
        "pricingConfigId": "config-id",
        "pricingConfigVersion": 1,
        "serviceType": "STANDARD",
        "vehicleType": "Sedan",
        "vehicleClass": "COMFORT",
        "pickup": { "lat": 38.7742, "lng": -9.1342, "address": "Aeroporto de Lisboa" },
        "destination": { "lat": 38.7678, "lng": -9.099, "address": "Gare do Oriente" },
        "estimatedDistance": 7.7,
        "estimatedDuration": 14,
        "distanceSource": "osrm",
        "durationSource": "osrm",
        "estimatedFare": 17.69,
        "currency": "EUR",
        "surgeMultiplier": 1,
        "status": "ACTIVE",
        "expiresAt": "2026-12-18T10:15:00.000Z",
        "acceptedAt": null,
        "consumedAt": null,
        "fareBreakdown": {
          "baseFare": 2.5,
          "distanceFare": 8.47,
          "timeFare": 3.5,
          "minimumFare": 5,
          "minimumFareApplied": true,
          "minimumFareAdjustment": 2.0,
          "subtotal": 5,
          "waitingMinutes": 0,
          "freeWaitingMinutes": 3,
          "billableWaitingMinutes": 0,
          "waitingCharge": 0,
          "bookingFee": 0.5,
          "serviceFee": 0.5,
          "additionalCharges": [
            {
              "chargeType": "ZONE_SURCHARGE",
              "description": "Zone surcharge: Lisbon Airport",
              "amount": 5,
              "currency": "EUR",
              "source": "ZONE:zone-id"
            }
          ],
          "additionalChargesTotal": 9.25,
          "surgeAmount": 0,
          "zoneSurcharges": [{ "zoneId": "zone-id", "zoneName": "Lisbon Airport", "amount": 5 }],
          "zoneSurchargeTotal": 7.5,
          "discountAmount": 3.48,
          "promoCode": "WELCOME20",
          "preDiscountSubtotal": 19.75,
          "taxAmount": 1.42,
          "taxSnapshot": { "mode": "EXCLUSIVE", "rate": 0.06, "taxableAmount": 19.75, "taxAmount": 1.42 },
          "grandTotal": 17.69,
          "finalPayableAmount": 17.69,
          "currency": "EUR",
          "calculationVersion": "16.1",
          "components": [
            { "componentType": "BASE_FARE", "description": "Base fare", "amount": 2.5, "direction": "ADDITION", "...": "" }
          ],
          "pricingSnapshot": { "calculationVersion": "16.1", "pricingConfigId": "config-id", "pricingConfigVersion": 1 }
        },
        "discountSnapshot": [{ "code": "WELCOME20", "discountType": "PERCENTAGE", "value": 20, "discountAmount": 3.48 }],
        "taxSnapshot": { "mode": "EXCLUSIVE", "rate": 0.06, "applied": true }
      }
    ]
  }
}
```

UI notes:
- Display components from `fareBreakdown.components` (ordered) or the flat fields; additions use
  `direction: "ADDITION"`, discount uses `"DEDUCTION"`, and the sum always equals `grandTotal`.
- Display `currency` and `expiresAt`; countdown expires the quote. If the Customer takes too long,
  request a new estimate; expired quotes remain viewable by id with `status: "EXPIRED"`.
- Do not assume a promo code was accepted: `promoCode: null` and `discountAmount: 0` means
  Promotion validation did not apply it. Use `POST /promotions/validate` for explicit error text.
- `taxSnapshot` may be `null` when no approved tax policy is configured.

### Get quote `GET /api/v1/pricing/quotes/:quoteId` (200)

Returns `data.quote` in the same shape. Cross-customer or unknown quote returns **404
`FARE_QUOTE_NOT_FOUND`** (existence hidden). A lazily expired quote returns 200 with
`status: "EXPIRED"`.

### Accept quote `POST /api/v1/pricing/quotes/:quoteId/accept` (200)

Returns `data.quote` with `status: "ACCEPTED"` and `acceptedAt`. Repeated accept before consumption
is idempotent (200). Errors: 404 `FARE_QUOTE_NOT_FOUND`, 409 `FARE_QUOTE_EXPIRED`,
409 `FARE_QUOTE_ALREADY_CONSUMED`, 409 `FARE_QUOTE_NOT_ACTIVE`.

### Booking with a quote

Send `quoteId` in `POST /api/v1/rides` (or `/rides/request`) with matching pickup/destination/
vehicleType; optional `promoCode` must match the quoted promo when supplied. Ride creation consumes
the quote once and stores `ride.fareQuoteId`; reuse returns 409 `FARE_QUOTE_ALREADY_CONSUMED`.
Route/vehicle mismatch returns 400 `FARE_QUOTE_ROUTE_MISMATCH`; expired quote returns 409
`FARE_QUOTE_EXPIRED`.

Legacy flow: `POST /api/v1/rides/estimate` returns the legacy breakdown array with `quoteId` per
item; sending `estimatedFare` with `POST /rides/request` still works and also persists/consumes a
quote. `POST /rides` without `quoteId`/`estimatedFare` computes and consumes a fresh quote.

## 3. Final fare read

`GET /api/v1/rides/:rideId/fare` (or operator/fleet/admin equivalents) returns 200:

```json
{
  "success": true,
  "data": {
    "fare": {
      "id": "ride-fare-id",
      "rideId": "ride-id",
      "quoteId": "quote-id",
      "customerId": "customer-profile-id",
      "driverId": "driver-profile-id",
      "operatorId": "operator-id",
      "pricingConfigId": "config-id",
      "pricingConfigVersion": 1,
      "distance": 10.0,
      "duration": 20,
      "waitingDuration": 8,
      "distanceSource": "VERIFIED_TRACKING",
      "durationSource": "RIDE_TIMESTAMPS",
      "subtotal": 5,
      "discountAmount": 4.2,
      "taxAmount": 1.2,
      "finalPayableAmount": 30.7,
      "adjustedPayableAmount": 28.7,
      "currency": "EUR",
      "calculationVersion": "16.1",
      "calculatedAt": "2026-12-18T10:20:00.000Z",
      "fareBreakdown": { "...same breakdown shape as quotes..." },
      "pricingSnapshot": { "calculationVersion": "16.1", "configuration": {}, "inputs": {}, "applied": {} },
      "adjustments": [
        {
          "id": "adjustment-id",
          "adjustmentType": "DISCOUNT",
          "originalAmount": 30.7,
          "adjustmentAmount": -2,
          "adjustedAmount": 28.7,
          "currency": "EUR",
          "reason": "Approved customer complaint resolution",
          "approvalStatus": "APPROVED",
          "actorId": "admin-user-id",
          "createdAt": "2026-12-18T10:25:00.000Z"
        }
      ]
    }
  }
}
```

Statuses/errors:
- 200 for owning Customer, assigned Driver, owning Operator/Fleet Manager (`DRIVER_VIEW`), Admin
  with `admin:ride:view`.
- 404 `FARE_FINAL_NOT_FOUND` when the Ride has not been completed/final fare not calculated yet.
- 403 for non-participants / unauthorized admins (`RIDE_ACCESS_DENIED` / `FARE_QUOTE_ACCESS_DENIED`).
- Non-admin viewers receive only `APPROVED` adjustments.

## 4. Admin pricing configuration

### Create `POST /api/v1/admin/pricing/configs` (201)

Permission `admin:pricing-config:manage`; step-up `GLOBAL_PRICING_CONFIG_CHANGE` when enforced.
Body: see [docs/backend/modules/Part-16/03-API-ENDPOINTS.md](../../backend/modules/Part-16/03-API-ENDPOINTS.md).
Requires `reason`. Returns `data.config` with `status: "DRAFT"` and auto versions by `name`.
Validation failures: 422 `VALIDATION_ERROR`; business failures 400 `PRICING_CONFIG_INVALID`.

### List `GET /api/v1/admin/pricing/configs?page=1&limit=20&status=&vehicleCategory=&serviceType=&serviceAreaId=`

Returns `data.configs` + `meta`.

### Get `GET /api/v1/admin/pricing/configs/:configId`

Returns `data.config` with `additionalCharges` and recent `history`.

### Update draft `PATCH /api/v1/admin/pricing/configs/:configId`

Only `DRAFT`; send only changed fields plus `reason`. Non-draft returns 409
`PRICING_CONFIG_NOT_EDITABLE`.

### Activate `POST /api/v1/admin/pricing/configs/:configId/activate` (202)

Permission `admin:pricing-config:approve` + step-up; body `{ "reason": "..." }`; optional
`Idempotency-Key` header. Returns:

```json
{
  "data": {
    "pricingConfigId": "config-id",
    "approval": {
      "approvalId": "approval-id",
      "status": "PENDING",
      "expiresAt": "...",
      "payloadHash": "64-hex",
      "replayed": false
    }
  }
}
```

Second administrator approves via `POST /api/v1/admin/approvals/:approvalId/approve` with
`{ "expectedPayloadHash": "<payloadHash>", "note": "optional" }`. Maker cannot approve own request.
Future effective date becomes `SCHEDULED` and activates via maintenance; immediate becomes `ACTIVE`
and supersedes prior live config for the scope.

### Deactivate `POST /api/v1/admin/pricing/configs/:configId/deactivate` (200)

`admin:pricing-config:manage`; body `{ reason }`; valid for ACTIVE/SCHEDULED; writes history/audit.

### History `GET /api/v1/admin/pricing/history?pricingConfigId=&action=&page=&limit=`

Returns `data.history` + `meta` (before/after snapshots, actor id, reason, timestamp).

### Monitoring `GET /api/v1/admin/pricing/monitoring`

Returns `data.metrics` (runtime counters/latency), `data.totals` (counts/averages/components),
`data.estimatedVsFinal`, quote/config status counts, adjustment totals, issue counts, event counts
and recent calculation issues.

## 5. Admin fare adjustments

`POST /api/v1/admin/rides/:rideId/fare-adjustments` — permission `admin:fare-adjustment:create`;
step-up `FINANCIAL_ADJUSTMENT` when enforced. `Idempotency-Key` header or body `idempotencyKey`.

```json
{
  "adjustmentType": "DISCOUNT",
  "adjustmentAmount": -2.0,
  "reason": "Approved customer complaint resolution",
  "evidenceReference": "SUPPORT-TICKET-1",
  "paymentReference": "payment-reference-if-post-payment"
}
```

Response 201 (or 200 for identical idempotent replay) `data.adjustment`:

```json
{
  "id": "adjustment-id",
  "rideId": "ride-id",
  "rideFareId": "ride-fare-id",
  "adjustmentType": "DISCOUNT",
  "originalAmount": 30.7,
  "adjustmentAmount": -2,
  "adjustedAmount": 28.7,
  "currency": "EUR",
  "reason": "Approved customer complaint resolution",
  "actorId": "admin-user-id",
  "approvalStatus": "APPROVED",
  "approvedById": "admin-user-id",
  "evidenceReference": "SUPPORT-TICKET-1",
  "paymentReference": null,
  "createdAt": "..."
}
```

- Adjustment amount is signed: positive increases payable, negative reduces; max 2 decimals.
- Original fare is never overwritten; concurrent adjustments serialize on the fare row.
- Errors: 400 `FARE_ADJUSTMENT_AMOUNT_INVALID` (zero/negative total/out of range), 409
  `FARE_ADJUSTMENT_FARE_REQUIRED` (Ride not completed/no final fare), 422 validation (reason/
  amount), 403 permission denied, 400 idempotency conflict.
- `GET /admin/rides/:rideId/fare-adjustments?approvalStatus=&page=&limit=` returns
  `data.adjustments` + `meta`; `GET .../:adjustmentId` returns one.

## 6. Error codes clients should branch on

`PRICING_CONFIG_NOT_FOUND`, `PRICING_CONFIG_NOT_APPLICABLE`, `PRICING_CONFIG_INVALID`,
`PRICING_CONFIG_NOT_EDITABLE`, `PRICING_CONFIG_SCOPE_CONFLICT`, `PRICING_CONFIG_ALREADY_ACTIVE`,
`PRICING_CONFIG_EFFECTIVE_DATE_INVALID`, `PRICING_CURRENCY_INVALID`,
`FARE_QUOTE_NOT_FOUND`, `FARE_QUOTE_EXPIRED`, `FARE_QUOTE_NOT_ACTIVE`,
`FARE_QUOTE_ALREADY_CONSUMED`, `FARE_QUOTE_ACCESS_DENIED`, `FARE_QUOTE_INVALID_LOCATION`,
`FARE_QUOTE_ROUTE_MISMATCH`, `FARE_QUOTE_ROUTE_UNAVAILABLE`, `FARE_DISTANCE_INVALID`,
`FARE_DISTANCE_EXCESSIVE`, `FARE_DISTANCE_DEVIATION`, `FARE_DISTANCE_UNVERIFIED`,
`FARE_DURATION_INVALID`, `FARE_DURATION_EXCESSIVE`, `FARE_DURATION_DEVIATION`,
`FARE_WAITING_INVALID`, `FARE_TOLLS_INVALID`, `FARE_CALCULATION_REVIEW_REQUIRED`,
`FARE_FINAL_NOT_FOUND`, `FARE_ADJUSTMENT_NOT_FOUND`, `FARE_ADJUSTMENT_INVALID`,
`FARE_ADJUSTMENT_REASON_REQUIRED`, `FARE_ADJUSTMENT_AMOUNT_INVALID`,
`FARE_ADJUSTMENT_FARE_REQUIRED`, `FARE_ADJUSTMENT_DUPLICATE`, `VALIDATION_ERROR`, plus existing
auth/RBAC codes. Complete table with HTTP statuses:
[docs/backend/modules/Part-16/06-ERRORS.md](../../backend/modules/Part-16/06-ERRORS.md).

## 7. Recommended UI flows

1. **Booking quote:** Customer enters route/vehicle/promo → estimate → show component breakdown
   with expiry countdown → optionally accept → create Ride with `quoteId` → if expired, request a
   new estimate and show new amount before booking.
2. **Final fare:** after Ride status becomes `COMPLETED` (or completion response returns
   `fareBreakdown`), call `GET /rides/:rideId/fare` to show final breakdown, waiting, additional
   charges, discounts, tax, currency and `adjustedPayableAmount` with adjustment history.
3. **Admin pricing:** list configs → create DRAFT → edit draft → request activation → show pending
   approval state/approvalId → second admin approves from approvals queue → show ACTIVE/SCHEDULED;
   history and monitoring tabs use the endpoints above.
4. **Admin adjustment:** find completed Ride fare → submit adjustment with required reason/evidence
   and idempotency key → show separate adjustment row and updated adjusted payable; never replace
   original fare display.
5. **Fare disputes:** a Customer raises a fare-related dispute through the existing Support Ticket
   flow (`POST /support/tickets` with the Ride ID and description/evidence). If support approves a
   correction, an Admin records it as a fare adjustment; the Customer then sees the separate
   adjustment and updated `adjustedPayableAmount` on `GET /rides/:rideId/fare`.
6. **Status/error handling:** treat 404 on quotes/fares as not-found/hidden, 409 as refresh-state
   conflicts (expired/consumed/config not editable), 422 as field validation, 403 as role/resource
   permission.
