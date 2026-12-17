# 08 - Validation

## GPS payload (§5.1)

| Field | Required | Rule |
|---|---|---|
| `latitude` | Yes | finite number, −90..90 |
| `longitude` | Yes | finite number, −180..180 |
| `accuracy` | Yes | positive finite number, ≤ `location.accuracy.max_meters` |
| `altitude` | No | finite number |
| `heading` | No | 0..360 |
| `speed` | No | ≥ 0, ≤ `location.validation.max_speed_kmh` (plausibility) |
| `timestamp` | Yes | valid ISO 8601 with offset; not > 5s future; age ≤ `location.update.max_age_seconds` |
| `sequence` | Recommended | non-negative integer; must not regress/conflict with latest accepted |
| `deviceId` / `sessionId` | No | 1..120 chars |

Legacy `PATCH /rides/location` / `driver_location_update` accepts `{ lat, lng }` (optional
accuracy/timestamp); missing accuracy uses the configured accepted threshold and missing timestamp
uses server receive time. It still runs the same ordering/authorization/state/cache pipeline.

## Ordering, duplicate and latest integrity

- A strictly older timestamp than the latest accepted state → `OUT_OF_ORDER_UPDATE`.
- Equal timestamp with equal sequence/coordinates → `DUPLICATE_UPDATE`; equal timestamp with
  conflicting sequence/coordinates → `SEQUENCE_CONFLICT`/out-of-order.
- When both sides have sequence, a lower sequence with a later timestamp → `SEQUENCE_CONFLICT`.
- Rejected/duplicate/out-of-order updates never replace `DriverLocationState` or Redis latest;
  PostgreSQL advisory lock + Redis Lua compare-and-set enforce this under concurrency.

## Freshness / authority

- `DriverLocationState` + `DriverLocationHistory` in PostgreSQL are authoritative; Redis is a
  recoverable cache.
- Freshness is based on server `receivedAt`; stale/missing cache or expired age is never treated as
  current. Offline with no active Ride is reported stale/unavailable; active Ride tracking continues.
- Accuracy/freshness thresholds are configurable through `location.*` settings.

## Geofence verification response

```json
{
  "verified": true,
  "distanceMeters": 85,
  "radiusMeters": 200,
  "locationFresh": true,
  "accuracyAccepted": true,
  "verifiedAt": "2026-12-01T12:00:00.000Z"
}
```

- `distanceMeters` is calculated by the backend (Haversine) from validated location against pickup;
  client-supplied distance is never accepted.
- If the latest location is stale, inaccurate or unavailable, `verified` is `false` and the relevant
  flag is false (`distanceMeters` may be `null` if unavailable).
- Part 15 only returns this result; Part 13 owns the final `DRIVER_ARRIVED` transition.

## Monitoring / privacy invariants

- `location.observability.ts` only accepts identifier/code/count context; raw coordinates cannot be
  logged.
- Outbox event payloads and audit summaries carry IDs/codes/counts only; sensitive coordinates are
  excluded from logs and audit dashboards.
