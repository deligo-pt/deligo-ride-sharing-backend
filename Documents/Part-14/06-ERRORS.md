# Part 14 - Errors

All errors use the shared envelope; branch on `code`, not `message`.

## Part 14 codes

| Code | HTTP | When |
|---|---|---|
| `DISPATCH_SESSION_NOT_FOUND` | 404 | Session id does not exist |
| `DISPATCH_ATTEMPT_NOT_FOUND` | 404 | Attempt history resource missing (reserved) |
| `OFFER_NOT_FOUND` | 404 | Offer does not exist |
| `OFFER_NOT_OWNED` | 403 | Offer belongs to another Driver |
| `OFFER_NOT_ACCEPTABLE` | 409 | Offer is rejected/withdrawn/not in acceptable state |
| `OFFER_EXPIRED` | 409 | Offer is past `expiresAt`/timed out |
| `OFFER_ALREADY_RESPONDED` | 409 | Trying to respond incompatibly (e.g. reject accepted offer) |
| `DRIVER_NOT_AVAILABLE` | 409 | Driver offline/busy/reserved |
| `DRIVER_NOT_ELIGIBLE` | 403 | Centralized EligibilityService refused the Driver |
| `DISPATCH_ACCESS_DENIED` | 403 | Resource-level access denied |
| `DISPATCH_NOT_RETRYABLE` | 409 | Retry requested for non-SEARCHING Ride or non-retryable state, or a Ride with no confirmed payment |
| `DISPATCH_ALREADY_ACTIVE` | 409 | Ride already has an active dispatch session |
| `DISPATCH_REDIS_UNAVAILABLE` | 503 | Redis discovery failed; fail-closed degraded mode |
| `DISPATCH_SERVICE_UNAVAILABLE` | 503 | Dispatch dependency unavailable |
| `DISPATCH_OPERATION_CONFLICT` | 409 | Concurrent guarded state change conflict |
| `DISPATCH_NO_ELIGIBLE_DRIVER` | 404 | No eligible Driver (reserved helper) |

## Part 13 codes used at the Part 14 boundary

| Code | HTTP | When |
|---|---|---|
| `RIDE_ALREADY_ASSIGNED` | 409 | Normal accept on a Ride already assigned/arriving/arrived; takeover rejected |
| `INVALID_RIDE_STATUS` | 409 | Accept/reject on cancelled/terminal/invalid Ride state |
| `RIDE_NOT_FOUND` | 404 | Unknown Ride |
| `RIDE_ACCESS_DENIED` | 403 | Compatibility accept without an offer for this Driver |
| `VALIDATION_ERROR` | 422 | Invalid UUID/payload/query input |
| `UNAUTHORIZED` / `FORBIDDEN` | 401 / 403 | Authentication/role failures |

Internal/provider details and stack traces are never exposed in production responses.
