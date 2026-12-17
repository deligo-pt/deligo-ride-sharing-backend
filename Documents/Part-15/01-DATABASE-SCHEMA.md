# 01 - Database Schema

Migration: `prisma/migrations/20261217090000_part15_location_tracking/`
Schema file: `prisma/schema/location.prisma` (relations added to `drivers.prisma`, `rides.prisma`, `users.prisma`).

`driverId` in the specification maps to `DriverProfile.id` (ADR-002). Prisma relation columns keep
the repository convention `driverProfileId`; API payloads, Redis keys, rooms and events expose the
logical `driverId` value.

## Enums

| Enum | Values |
|---|---|
| `LocationSource` | `GPS`, `NETWORK`, `FUSED`, `MANUAL`, `UNKNOWN` |
| `DriverLocationFreshness` | `FRESH`, `STALE` |
| `RideTrackingSessionStatus` | `ACTIVE`, `COMPLETED`, `REVOKED`, `CANCELLED` |
| `GeofenceType` | `PICKUP`, `DESTINATION`, `SERVICE_AREA`, `RESTRICTED_ZONE`, `OPERATIONAL_AREA`, `OTHER` |
| `GeofenceStatus` | `ACTIVE`, `INACTIVE` |
| `LocationRiskSignalType` | `LARGE_JUMP`, `IMPOSSIBLE_SPEED`, `REPEATED_COORDINATES`, `INCONSISTENT_TIMESTAMP`, `REPEATED_POOR_ACCURACY`, `SEQUENCE_CONFLICT`, `OTHER` |

## `DriverLocationState` (`driver_location_states`)

Authoritative persistent latest validated location (one row per Driver; `driverProfileId` unique).
Redis is only a cache and can be rebuilt from this table without extending freshness.

Fields: `id`, `driverProfileId` (unique FK → `DriverProfile`, cascade), `rideId` (nullable FK → `Ride`,
set null), `latitude`, `longitude`, `accuracy`, `altitude`, `heading`, `speed`, `recordedAt`
(device timestamp), `receivedAt` (server timestamp), `sequence`, `source`, `freshness`, `staleAt`,
`deviceId`, `sessionId`, `createdAt`, `updatedAt`.

Indexes: `(freshness, receivedAt)`, `(rideId)`, `(receivedAt)`.

## `DriverLocationHistory` (`driver_location_history`)

Append-only validated GPS history (Part 15 §12.1). Never updated after insert; removal only by the
configured retention cleanup.

Fields: `id`, `driverProfileId` (FK → `DriverProfile`, Restrict), `rideId` (nullable FK → `Ride`,
SetNull), `latitude`, `longitude`, `accuracy`, `altitude`, `heading`, `speed`, `recordedAt`
(device time), `receivedAt` (server time), `sequence`, `source`, `deviceId`, `sessionId`,
`dedupeKey` (unique, SHA-256 of driver + ride + recordedAt + sequence + coordinates + source),
`createdAt`.

Indexes: `(driverProfileId, recordedAt)`, `(rideId, recordedAt)`, `(receivedAt)`.

## `RideTrackingSession` (`ride_tracking_sessions`)

Durable Customer live-tracking session for a Ride. History is preserved when a Driver is reassigned;
the migration adds a partial unique index enforcing at most one `ACTIVE` session per Ride:

```sql
CREATE UNIQUE INDEX "ride_tracking_sessions_one_active_per_ride"
  ON "ride_tracking_sessions"("rideId") WHERE "status" = 'ACTIVE';
```

Fields: `id`, `rideId` (FK → `Ride`, cascade), `driverProfileId` (FK → `DriverProfile`, Restrict),
`customerProfileId` (FK → `CustomerProfile`, Restrict), `status`, `startedAt`, `endedAt`,
`revokedAt`, `revocationReason`, `metadata`, `createdAt`, `updatedAt`.

Indexes: `(rideId, status)`, `(driverProfileId, status)`, `(customerProfileId, status)`,
`(status, updatedAt)`.

## `Geofence` (`geofences`)

Domain-owned configurable geofence records (Part 25 §1.4): `id`, `name`, `centerLatitude`,
`centerLongitude`, `radiusMeters`, `type`, `status`, `serviceArea`, `metadata`, `createdAt`,
`updatedAt`. Index: `(status, type)`.

## `LocationRiskSignal` (`location_risk_signals`)

Suspicious movement/risk evidence (never automatically declared fraud): `id`, `driverProfileId`,
`rideId`, `type`, `severity`, `details`, `createdAt`. Indexes: `(driverProfileId, createdAt)`,
`(type, createdAt)`, `(rideId, createdAt)`. Details never contain unnecessary coordinates.

## `DriverLocationPreference` (`driver_location_preferences`)

Driver-level tracking preference (`trackingEnabled`, default `true`), one row per Driver
(`driverProfileId` unique). Active-Ride tracking cannot be disabled by this preference.
