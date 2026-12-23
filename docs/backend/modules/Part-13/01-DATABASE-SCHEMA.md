# Part 13 - Database Schema

Migration: `prisma/migrations/20261212100000_part13_ride_management/migration.sql`.
Schema: `prisma/schema/rides.prisma` and `prisma/schema/audit.prisma`.

## 1. `RideStatus`

| Value | Kind | Meaning |
|---|---|---|
| `REQUESTED` | canonical | Request created. |
| `SEARCHING` | canonical | Dispatch is looking for a Driver. |
| `DRIVER_ASSIGNED` | canonical | A Driver is the final assignee. |
| `DRIVER_ARRIVING` | canonical | Assigned Driver is travelling to pickup. |
| `DRIVER_ARRIVED` | canonical | Driver is at pickup. |
| `IN_PROGRESS` | canonical | Trip started. |
| `COMPLETED` | canonical terminal | Trip finished. |
| `CANCELLED` | canonical terminal | Cancelled by a permitted actor. |
| `NO_DRIVER_FOUND` | canonical terminal | Search ended with no assignable Driver. |
| `EXPIRED` | canonical terminal | Request expired without assignment. |
| `SCHEDULED` | legacy/pre-dispatch | Future recurring ride, not yet dispatchable. |
| `ACCEPTED` | legacy alias | Pre-Part-13 name for `DRIVER_ASSIGNED`. |
| `EMERGENCY` | safety overlay | Set by the SOS flow, not the normal lifecycle. |

`acceptedAt` remains for old rows; new assignments also set `assignedAt`.

## 2. `Ride` additions

| Column | Type | Purpose |
|---|---|---|
| `rideReference` | `String @unique` | Human-readable `RIDE-YYYYMMDD-XXXXXXXX`. |
| `operatorId`, `vehicleId` | FK, nullable | Assignment snapshot for Operator queries. |
| `rideType` | `String?` | Requested service type. |
| `passengerCount` | `Int` | Validated against the vehicle category capacity. |
| `customerInstructions` | `Text?` | Optional note. |
| `paymentMethod`, `paymentMethodReference` | enum/text, nullable | Payment readiness input. |
| `currency` | `String` | Defaults to `EUR`. |
| `version` | `Int` | Optimistic concurrency guard. |
| `searchStartedAt`, `assignedAt`, `driverArrivingAt`, `noDriverFoundAt`, `expiredAt` | timestamps | Lifecycle timestamps. |
| `finalFareBreakdown` | `Json?` | Part 16 final fare snapshot returned to the client. |
| `ratingEligible` | `Boolean` | Set on completion. |
| `cancelledById`, `cancelledByRole`, `cancellationNote`, `cancellationFeeReference` | fields | Structured cancellation record. |

Checks: passenger count `1..20`, coordinate ranges, non-negative fares/version.

## 3. `RideStatusHistory`

Append-only. One row is written in the same transaction as every status change.

| Column | Meaning |
|---|---|
| `rideId` | FK to `Ride` (cascade only on a hard delete; the API soft-deletes). |
| `previousStatus` | Stored status before the change (null on creation). |
| `newStatus` | Stored status after the change. |
| `actorId`, `actorRole` | Who acted. Automated writers store a null role. |
| `actionSource` | `CUSTOMER_APP`, `DRIVER_APP`, `ADMIN_API`, `DISPATCH`, `SCHEDULER`, `SYSTEM`, `API`. |
| `action` | `CREATE`, `ACTIVATE`, `START_SEARCH`, `RELEASE_DRIVER`, `ASSIGN_DRIVER`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`, `START`, `COMPLETE`, `CANCEL`, `NO_DRIVER_FOUND`, `EXPIRE`, `ESCALATE_EMERGENCY`, `CORRECT`. |
| `reason`, `metadata` | Human reason and structured context. |

The application exposes no update or delete path for this table.

## 4. `RideAssignment`

One row per final assignment attempt. Historical rows are preserved.

| Column | Meaning |
|---|---|
| `rideId`, `driverProfileId`, `vehicleId`, `operatorId` | Snapshot of the assignment. |
| `status` | `OFFERED`, `ACCEPTED`, `ACTIVE`, `REASSIGNED`, `RELEASED`, `CANCELLED`, `EXPIRED`. |
| `previousAssignmentId` | Unique link to the assignment this row replaced. |
| `assignedById`, `assignedAt`, `acceptedAt`, `endedAt`, `endReason` | Audit fields. |

Partial unique indexes:

- `ride_assignments_active_ride_key` - one live row (`OFFERED`/`ACCEPTED`/`ACTIVE`) per ride.
- `ride_assignments_active_driver_key` - one `ACTIVE` row per Driver.

## 4.1 `RideOffer`

Records which Drivers Dispatch actually offered a Ride to. Part 14 owns the offer lifecycle; only an
unexpired `SENT` offer may be accepted.

| Column | Meaning |
|---|---|
| `rideId`, `driverProfileId` | Unique pair; a Driver appears at most once per Ride. |
| `status` | `PENDING`, `SENT`, `ACCEPTED`, `REJECTED`, `TIMED_OUT`, `WITHDRAWN`, `FAILED` (legacy `ACTIVE` rows migrated to `SENT`). |
| `dispatchSessionId`, `deliveryStatus`, `sentAt`, `expiresAt`, `respondedAt`, `rejectionReason`, delivery timestamps | Part 14 offer/session/delivery tracking. |
| `offeredAt`, `withdrawnAt`, `createdAt`, `updatedAt` | Offer lifecycle timestamps. |

Assignment accepts the winner's offer and withdraws the rest in the same transaction. Cancellation
and terminal outcomes withdraw every outstanding offer/attempt, so an old offer cannot assign a
cancelled Ride. See `docs/backend/modules/Part-14/01-DATABASE-SCHEMA.md`.

## 5. `RideIdempotencyRecord`

| Column | Meaning |
|---|---|
| `customerId` + `idempotencyKey` | Unique pair; the same key cannot be reused by another customer. |
| `payloadHash` | SHA-256 of the canonical request payload. |
| `rideId` | The ride created by the first request. |
| `responseSnapshot` | Minimal response snapshot for diagnostics. |
| `expiresAt` | Retention boundary (`RIDE_IDEMPOTENCY_RETENTION_HOURS`, default 24 h). |

An expired row is removed lazily by the next request carrying that key.

## 6. `RideEventOutbox`

Transactional outbox for ride events: `RIDE_REQUESTED`, `RIDE_SEARCH_STARTED`,
`RIDE_DRIVER_ASSIGNED`, `RIDE_DRIVER_REASSIGNED`, `RIDE_DRIVER_ARRIVING`, `RIDE_DRIVER_ARRIVED`,
`RIDE_STARTED`, `RIDE_COMPLETED`, `RIDE_CANCELLED`, `RIDE_NO_DRIVER_FOUND`, `RIDE_EXPIRED`.

`idempotencyKey` is unique (`<EVENT>:<rideId>` or `<EVENT>:<rideId>:<assignmentId>`), so a retried
transition cannot create a second event. A row becomes `PUBLISHED` only after a configured transport
succeeds. A missing transport leaves it `PENDING` with an explanatory `lastError`. Transport failures
use exponential backoff and become `FAILED` after three attempts; the maintenance sweep requeues a
cooled-down `FAILED` row to `PENDING` so it is not permanently stranded. `lockedUntil` provides a
multi-worker claim lease, and server/worker bootstraps register the real transport (Part 14 consumer).

## 7. `AuditLog`

Platform-wide privileged-action log (`audit_logs`). Part 13 writes `RIDE_CANCELLED` and
`RIDE_REASSIGNED` rows with actor, role, before/after, IP and user agent. `actorId` deliberately has
no foreign key so the log survives account deletion.

## 8. Invariants

- A Driver has at most one live ride (`rides_driverProfileId_active_key`).
- A Customer has at most one waiting/searching/running ride (`rides_customerId_active_key`).
  `SCHEDULED` rides do not count.
- A ride has at most one live assignment, and a Driver at most one `ACTIVE` assignment.
- `COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND` and `EXPIRED` are terminal.
