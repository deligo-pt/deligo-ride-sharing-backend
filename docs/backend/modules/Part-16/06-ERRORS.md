# 06 – Errors

Error payload format is the shared API envelope `{ success: false, statusCode, message, code, errorSources? }`.

| Code | HTTP | When |
|---|---|---|
| `PRICING_CONFIG_NOT_FOUND` | 404 | Unknown config id |
| `PRICING_CONFIG_NOT_APPLICABLE` | 409 | No ACTIVE config matches the scope/effective time |
| `PRICING_CONFIG_INVALID` | 400 | Business validation failed (e.g. surge above configured max) |
| `PRICING_CONFIG_NOT_EDITABLE` | 409 | PATCH on non-DRAFT config |
| `PRICING_CONFIG_CONFLICT` | 409 | Invalid state transition / version mismatch during final fare |
| `PRICING_CONFIG_SCOPE_CONFLICT` | 409 | Ambiguous equally specific active configs / duplicate scheduled scope |
| `PRICING_CONFIG_ALREADY_ACTIVE` | 409 | Activating an already active config |
| `PRICING_CONFIG_EFFECTIVE_DATE_INVALID` | 400 | Invalid effective period |
| `PRICING_CURRENCY_INVALID` | 400 | Unsupported/invalid currency |
| `FARE_QUOTE_NOT_FOUND` | 404 | Missing quote or cross-customer quote access |
| `FARE_QUOTE_EXPIRED` | 409 | Accept/consume expired quote |
| `FARE_QUOTE_NOT_ACTIVE` | 409 | Quote status CANCELLED/EXPIRED/other not usable |
| `FARE_QUOTE_ALREADY_CONSUMED` | 409 | Quote already used by a Ride |
| `FARE_QUOTE_ACCESS_DENIED` | 403 | Unauthorized fare access |
| `FARE_QUOTE_INVALID_LOCATION` | 400 | Invalid pickup/destination/stop coordinates |
| `FARE_QUOTE_ROUTE_MISMATCH` | 400 | Ride request doesn't match quoted route/vehicle |
| `FARE_QUOTE_ROUTE_UNAVAILABLE` | 503 | Routing provider unavailable |
| `FARE_DISTANCE_INVALID` | 400 | Non-finite/non-positive/negative distance hint |
| `FARE_DISTANCE_EXCESSIVE` | 400/422 | Distance exceeds configured maximum |
| `FARE_DISTANCE_DEVIATION` | 400 | Driver hint deviates excessively from estimate |
| `FARE_DISTANCE_UNVERIFIED` | 422 | No verified distance and routing fallback unavailable |
| `FARE_DURATION_INVALID` | 400/422 | Missing/invalid start/completion timestamps or hint |
| `FARE_DURATION_EXCESSIVE` | 400/422 | Duration exceeds configured maximum |
| `FARE_DURATION_DEVIATION` | 400/422 | Duration deviates excessively from estimate |
| `FARE_WAITING_INVALID` | 400 | Negative or above-limit waiting minutes hint |
| `FARE_TOLLS_INVALID` | 400 | Tolls outside `0..pricing.tolls.max_amount` |
| `FARE_CALCULATION_REVIEW_REQUIRED` | 422 | Manual-review distance fallback policy or unverifiable input |
| `FARE_FINAL_NOT_FOUND` | 404 | Ride has no final fare yet |
| `FARE_ADJUSTMENT_NOT_FOUND` | 404 | Adjustment missing |
| `FARE_ADJUSTMENT_INVALID` | 400 | Adjustment request validation conflict |
| `FARE_ADJUSTMENT_REASON_REQUIRED` | 400 | Missing/short adjustment reason |
| `FARE_ADJUSTMENT_AMOUNT_INVALID` | 400 | Zero/signed invalid or adjusted payable below zero |
| `FARE_ADJUSTMENT_FARE_REQUIRED` | 409 | No final fare exists for adjustment |
| `FARE_ADJUSTMENT_DUPLICATE` | 400 | Idempotency key reused with different payload |

Part 13 compatibility: completion hint failures thrown through
`POST /driver/rides/:rideId/complete` are mapped to the existing
`RIDE_FINAL_TELEMETRY_INVALID` (400) response code.

Standard validation errors use `VALIDATION_ERROR` (422) with `errorSources`.
