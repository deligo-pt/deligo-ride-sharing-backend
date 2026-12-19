# 03 – API Endpoints

Base path: `/api/v1`. All endpoints require `Authorization: Bearer <accessToken>`.

## Admin pricing configuration (`/admin/pricing`)

| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| POST | `/admin/pricing/configs` | `admin:pricing-config:manage` | Create DRAFT configuration (`reason` required) |
| GET | `/admin/pricing/configs` | `admin:pricing-config:view` | List/filter configs (`page`, `limit`, `status`, `vehicleCategory`, `serviceType`, `serviceAreaId`) |
| GET | `/admin/pricing/configs/:configId` | `admin:pricing-config:view` | Config details + recent history |
| PATCH | `/admin/pricing/configs/:configId` | `admin:pricing-config:manage` | Update a DRAFT config only (`reason` required); active/scheduled returns 409 |
| POST | `/admin/pricing/configs/:configId/activate` | `admin:pricing-config:approve` | Submit Maker-Checker `PRICING_CONFIG_ACTIVATION` approval (202, `approval` object with `approvalId`, `payloadHash`) |
| POST | `/admin/pricing/configs/:configId/deactivate` | `admin:pricing-config:manage` | Deactivate ACTIVE/SCHEDULED config (`reason` required) |
| GET | `/admin/pricing/history` | `admin:pricing-config:view` | Configuration history (`pricingConfigId`, `action`, pagination) |
| GET | `/admin/pricing/monitoring` | `admin:pricing-config:view` | Runtime metrics, totals, issues, event/status counts |

Maker-checker approval uses the shared engine:
`POST /admin/approvals/:approvalId/approve` with `{ expectedPayloadHash, note? }`, guarded by
`admin:pricing-config:approve`; creating with a future `effectiveFrom` yields status `SCHEDULED`
after approval and is activated by the maintenance job when due.

### Create / update payload

```json
{
  "name": "standard-sedan",
  "vehicleCategory": "Sedan",
  "serviceType": "STANDARD",
  "serviceAreaId": null,
  "baseFare": 2.5,
  "pricePerKm": 1.1,
  "pricePerMinute": 0.25,
  "minimumFare": 5,
  "waitingChargePerMinute": 0.2,
  "freeWaitingMinutes": 3,
  "bookingFee": 0.5,
  "surgeMultiplier": 1,
  "surgeEnabled": false,
  "surgeEligibleComponents": [],
  "currency": "EUR",
  "taxPolicy": { "mode": "EXCLUSIVE", "rate": 0.06, "taxableComponents": ["ALL"] },
  "effectiveFrom": "2026-12-17T10:00:00.000Z",
  "effectiveUntil": null,
  "additionalCharges": [
    {
      "chargeType": "AIRPORT_SURCHARGE",
      "description": "Airport surcharge",
      "amount": 1.5,
      "calculationMethod": "FLAT",
      "applicability": { "vehicleTypes": ["Sedan"] },
      "effectiveFrom": null,
      "effectiveUntil": null,
      "currency": "EUR",
      "taxTreatment": "TAXABLE",
      "evidenceRequired": false
    }
  ],
  "reason": "Approved pricing change"
}
```

## Customer pricing (`/pricing`)

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/pricing/estimate` | Calculate estimated fare, persist FareQuote, emit `fare.quote.created`; returns `{ quotes: [...] }` (201) |
| GET | `/pricing/quotes/:quoteId` | Retrieve own quote (expired quotes lazily become `EXPIRED`; cross-customer returns 404) |
| POST | `/pricing/quotes/:quoteId/accept` | Accept own active quote (`ACCEPTED`; idempotent before consumption; expired/consumed rejected) |

Estimate request accepts flat (`pickupLat`, `pickupLng`, `dropoffLat`, `dropoffLng`) or nested
`pickup`/`destination` `{ lat, lng, address? }`, optional `vehicleType`, `serviceType`,
`serviceAreaId`, `promoCode`, and up to 5 `stops` `{ address?, lat, lng }`.

Existing `POST /rides/estimate` remains as a compatibility alias and returns the legacy array shape
with added `quoteId`; `POST /rides` / `POST /rides/request` accept optional `quoteId` and consume it
atomically in Ride creation. If the client uses the legacy `estimatedFare` flow, a persisted quote
is resolved/created and consumed the same way.

Example quote response `data.quotes[0]`:

```json
{
  "id": "quote-id",
  "customerId": "customer-profile-id",
  "pricingConfigId": "config-id",
  "pricingConfigVersion": 1,
  "vehicleType": "Sedan",
  "vehicleClass": "COMFORT",
  "estimatedDistance": 7.7,
  "estimatedDuration": 14,
  "distanceSource": "osrm|mapbox|haversine_fallback",
  "durationSource": "osrm|mapbox|haversine_fallback",
  "estimatedFare": 17.69,
  "currency": "EUR",
  "surgeMultiplier": 1,
  "status": "ACTIVE",
  "expiresAt": "2026-12-17T10:15:00.000Z",
  "fareBreakdown": {
    "baseFare": 2.5,
    "distanceFare": 8.47,
    "timeFare": 3.5,
    "minimumFareApplied": true,
    "minimumFareAdjustment": 0,
    "subtotal": 5,
    "waitingCharge": 0,
    "bookingFee": 0.5,
    "additionalChargesTotal": 9.25,
    "surgeAmount": 0,
    "zoneSurcharges": [{ "zoneId": "...", "zoneName": "...", "amount": 5 }],
    "zoneSurchargeTotal": 7.5,
    "discountAmount": 3.48,
    "promoCode": "WELCOME20",
    "taxAmount": 1.42,
    "grandTotal": 17.69,
    "finalPayableAmount": 17.69,
    "preDiscountSubtotal": 19.75,
    "components": ["full FareComponent array"],
    "pricingSnapshot": { "calculationVersion": "16.1" }
  },
  "discountSnapshot": ["..."],
  "taxSnapshot": { "mode": "EXCLUSIVE", "rate": 0.06, "taxableAmount": 19.75, "taxAmount": 1.19 }
}
```

## Ride fare read

| Method | Endpoint | Access |
|---|---|---|
| GET | `/rides/:rideId/fare` | Owning Customer, assigned Driver, Admin with `admin:ride:view` |
| GET | `/operator/rides/:rideId/fare` | Approved Operator that owns the Ride |
| GET | `/fleet-manager/rides/:rideId/fare` | Fleet Manager with active approved membership + `DRIVER_VIEW` |
| GET | `/admin/rides/:rideId/fare` | Admin with `admin:ride:view` |

Returns `data.fare`: authoritative `RideFare` fields, `fareBreakdown`, `pricingSnapshot`,
`finalPayableAmount`, `adjustedPayableAmount`, `adjustments` (non-admins see only APPROVED
adjustments). Returns 404 `FARE_FINAL_NOT_FOUND` if the Ride has no final fare yet.

Fare disputes raised by Customers use the existing Support Ticket API (`POST /support/tickets`
with the `rideId`); authorized resolutions are recorded through the fare adjustment endpoints below.

## Admin fare adjustments (`/admin/rides`)

| Method | Endpoint | Permission |
|---|---|---|
| POST | `/admin/rides/:rideId/fare-adjustments` | `admin:fare-adjustment:create` (step-up `FINANCIAL_ADJUSTMENT`) |
| GET | `/admin/rides/:rideId/fare-adjustments` | `admin:ride:view` |
| GET | `/admin/rides/:rideId/fare-adjustments/:adjustmentId` | `admin:ride:view` |

Post body: `{ adjustmentType, adjustmentAmount (signed, non-zero, max 2 decimals), reason (required),
evidenceReference?, paymentReference?, idempotencyKey? }`; `Idempotency-Key` header is also accepted.
Successful create returns 201 (or 200 for replay), creates a separate `FareAdjustment`, preserves the
original `RideFare`, writes `pricing.fare.adjusted` audit and `fare.adjusted` outbox event.
