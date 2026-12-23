# Part 14 - Database Schema

Migration: `prisma/migrations/20261215090000_part14_dispatch/migration.sql`.
Schema: `prisma/schema/dispatch.prisma` and `prisma/schema/rides.prisma`.

## 1. Enums

### `DispatchSessionStatus`
`PENDING`, `SEARCHING`, `OFFER_SENT`, `WAITING_FOR_RESPONSE`, `ASSIGNED`, `REASSIGNING`,
`NO_DRIVER_FOUND`, `CANCELLED`, `FAILED`.

### `DispatchAttemptStatus`
`PENDING`, `SENT`, `ACCEPTED`, `REJECTED`, `TIMED_OUT`, `WITHDRAWN`, `FAILED`.

### `RideOfferStatus` (reuses existing `ride_offers`)
`PENDING`, `SENT`, `ACCEPTED`, `REJECTED`, `TIMED_OUT`, `WITHDRAWN`, `FAILED`.
Legacy pre-Part-14 `ACTIVE` rows are migrated to `SENT` in the migration; there is no second offer
table.

### `OfferDeliveryStatus`
`PERSISTED`, `DELIVERY_ATTEMPTED`, `DELIVERED`, `ACKNOWLEDGED`, `DELIVERY_FAILED`.

### `DispatchEventType`
`DISPATCH_STARTED`, `DRIVER_OFFER_CREATED`, `DRIVER_OFFER_SENT`, `DRIVER_OFFER_ACCEPTED`,
`DRIVER_OFFER_REJECTED`, `DRIVER_OFFER_EXPIRED`, `DRIVER_OFFER_WITHDRAWN`, `DISPATCH_FAILED`,
`DISPATCH_RESTARTED`, `DRIVER_ELIGIBILITY_CHANGED`, `DRIVER_AVAILABILITY_CHANGED`.

## 2. Tables

### `dispatch_sessions` (`DispatchSession`)
Fields: `id`, `rideId`, `status`, `searchRound`, `currentRadiusKm`, `startedAt`, `completedAt`,
`failureReason`, `lastActionAt`, `nextActionAt`, `leaseExpiresAt`, `correlationId`,
`restartedFromSessionId`, `metadata`, `previousDriverProfileId`, timestamps.

- Unique partial index `dispatch_sessions_one_active_per_ride` enforces at most one active session
  (`PENDING`, `SEARCHING`, `OFFER_SENT`, `WAITING_FOR_RESPONSE`, `REASSIGNING`) per Ride.
- Historical sessions are preserved when a retry/reassignment starts a new epoch.

### `dispatch_attempts` (`DispatchAttempt`)
Fields: `id`, `dispatchSessionId`, `rideId`, `driverProfileId`, `offerId`, `status`, `searchRound`,
`distanceKm`, `sentAt`, `respondedAt`, `expiresAt`, `rejectionReason`, `metadata`, timestamps.

- Unique `(dispatchSessionId, driverProfileId)` prevents duplicate attempts to one Driver in a
  session.
- `offerId` references the single canonical `ride_offers` row; multiple historic attempts may point
  to the same offer row if a Ride is reassigned and a previously-withdrawn candidate is re-offered.

### `ride_offers` (extended existing model)
Adds `dispatchSessionId`, `deliveryStatus`, `sentAt`, `expiresAt`, `respondedAt`,
`rejectionReason`, `deliveryAttemptedAt`, `deliveredAt`, `acknowledgedAt`, `createdAt`,
`updatedAt`; retains `rideId`, `driverProfileId`, status, `offeredAt`, `withdrawnAt` and the unique
`(rideId, driverProfileId)` constraint. Expiry + status is the recovery-safe reservation record.

### `dispatch_history`
Append-only durable state changes: `id`, `dispatchSessionId`, `rideId`, `attemptId`, `offerId`,
`action`, `fromStatus`, `toStatus`, `actorId`, `actorRole`, `reason`, `metadata`, `correlationId`,
`createdAt`.

### `dispatch_event_outbox`
Transactional Part 14 outbox: `id`, `eventId`, `eventType`, `version`, `rideId`, `sessionId`,
`offerId`, `driverProfileId`, `idempotencyKey`, `payload`, `correlationId`, `status`, `attempts`,
`availableAt`, `lockedUntil`, `publishedAt`, `lastError`, timestamps. A row becomes `PUBLISHED` only
after transport delivery succeeds.

### `domain_event_inbox`
Duplicate-delivery guard: unique `(eventId, consumer)`, `processedAt`.

### `ride_event_outbox` extension
Adds `lockedUntil` for multi-worker claim leases. Recoverable `FAILED` events are requeued after the
configured cooldown, and missing transports never mark events `PUBLISHED`.

## 3. Relationship to Part 13

- No second `RideAssignment` or `RideStatusHistory`: Part 13 remains the sole owner of Ride status
  and final assignment.
- No second `RideOffer` table: Part 14 evolves and uses the existing one.
- `DriverReservation` table is intentionally omitted by default; `RideOffer.expiresAt`/status plus
  database constraints and Redis TTL keys provide recovery. The reserved config key is documented in
  `02-CONFIGURATION-AND-SEED.md`.
