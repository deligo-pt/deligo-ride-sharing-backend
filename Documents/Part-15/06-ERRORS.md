# 06 - Errors

All errors use the shared envelope with `code`; branch on HTTP status + `code`.

## Ingestion / Driver

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `LOCATION_INVALID` | Payload/schema invalid inside service (socket/legacy). |
| 400/422 | `VALIDATION_ERROR` or `LOCATION_INVALID_*` | Route validation failure (coordinates, timestamp, heading, etc.). |
| 400 | `LOCATION_INVALID_COORDINATES` | Latitude/longitude out of range or non-finite. |
| 400 | `LOCATION_INVALID_TIMESTAMP` | Malformed/future timestamp. |
| 400 | `LOCATION_STALE_UPDATE` | Device timestamp older than configured max age. |
| 400 | `LOCATION_ACCURACY_TOO_LOW` | Accuracy exceeds `location.accuracy.max_meters`. |
| 400 | `LOCATION_INVALID_SPEED` | Speed negative or above configured max. |
| 400 | `LOCATION_INVALID_HEADING` | Heading outside 0–360. |
| 409 | `LOCATION_DUPLICATE_UPDATE` | Same accepted update replayed. |
| 409 | `LOCATION_OUT_OF_ORDER_UPDATE` | Update older than latest accepted location. |
| 409 | `LOCATION_SEQUENCE_CONFLICT` | Sequence conflicts with latest accepted update. |
| 409 | `LOCATION_TRACKING_DISABLED` | Preference disabled while no active Ride. |
| 409 | `LOCATION_TRACKING_REQUIRED_FOR_ACTIVE_RIDE` | Attempt to disable tracking during active Ride. |
| 409 | `LOCATION_DRIVER_OFFLINE` | Update while offline and not on an active Ride. |
| 403 | `LOCATION_TRACKING_NOT_AUTHORIZED` | Driver account/profile not authorized for tracking. |
| 403 | `LOCATION_TRACKING_REVOKED` | Tracking authorization revoked. |
| 403 | `LOCATION_DRIVER_INACTIVE` | Driver account deleted/inactive. |
| 404 | `LOCATION_DRIVER_NOT_FOUND` | No Driver profile for authenticated User. |
| 503 | `LOCATION_CACHE_UNAVAILABLE` | Redis cache unavailable (legacy/socket errors where thrown); HTTP ingestion reports `cacheUpdated:false` with 200 accepted state. |

## Customer tracking

| HTTP | Code | Meaning |
|---|---|---|
| 404 | `RIDE_NOT_FOUND` | Ride does not exist or belongs to another Customer (existence hidden). |
| 403 | `RIDE_TRACKING_ACCESS_DENIED` / `RIDE_TRACKING_JOIN_DENIED` | Not authorized to track. |
| 409 | `RIDE_TRACKING_UNAVAILABLE` | Tracking not available for current Ride state. |
| 422 | `VALIDATION_ERROR` | Invalid `rideId` UUID. |

## Operator / Fleet Manager / Admin

| HTTP | Code | Meaning |
|---|---|---|
| 404 | `DRIVER_NOT_FOUND` | Driver not associated with the Operator / not found. |
| 403 | `RBAC_PERMISSION_DENIED` | Missing Admin permission or Fleet Manager permission. |
| 403 | `RBAC_MEMBERSHIP_INACTIVE` / `RBAC_OPERATOR_INACTIVE` | Fleet membership/Operator inactive. |
| 400 | `RBAC_OPERATOR_SCOPE_REQUIRED` | Multi-operator Fleet Manager must send `X-Operator-Id`. |
| 403 | `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_INVALID` | History/monitoring/geofence step-up proof missing/invalid. |
| 429 | `RATE_LIMIT_EXCEEDED` / `RATE_LIMIT_UNAVAILABLE` | Location HTTP rate limiter. |
| 503 | `RATE_LIMIT_UNAVAILABLE` | Redis unavailable for fail-closed location limiter. |

## Geofence

| HTTP/Service | Code | Meaning |
|---|---|---|
| 400 | `LOCATION_INVALID_PICKUP` | Pickup verification coordinates invalid. |
| 400 | `GEOFENCE_INVALID` | Geofence definition invalid. |
| 404 | `GEOFENCE_NOT_FOUND` | Geofence record missing. |

Geofence verification returns `verified:false` (not an exception) for unavailable/stale/inaccurate
locations or outside-radius; Part 13 maps these to Ride errors.
