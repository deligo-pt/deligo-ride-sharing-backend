# Part 15 - Real-Time Location Tracking System

Backend documentation for Part 15: authenticated Driver GPS ingestion, validation/ordering, latest
location persistence and Redis cache, Part 14 GEO integration, Socket.IO live tracking, Customer
tracking sessions, Operator/Fleet Manager/Admin location access, geofence/pickup verification,
location history/retention, auditing, monitoring and background recovery.

Part 15 does **not** own Ride lifecycle/status (Part 13), Driver availability/dispatch GEO
membership/matching (Part 14) or a second event/outbox delivery system. `driverId` means
`DriverProfile.id` everywhere (ADR-002); `customerId` means `CustomerProfile.id` (ADR-001).

| Document | Contents |
|---|---|
| [01 - Database Schema](./01-DATABASE-SCHEMA.md) | Prisma location models/enums, relations, indexes and migration |
| [02 - Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Global Settings `location.*`, env seed defaults, retention seam and pending decisions |
| [03 - API Endpoints](./03-API-ENDPOINTS.md) | Driver/Customer/Operator/Fleet Manager/Admin HTTP endpoints, Socket.IO events and rooms |
| [04 - Workflows](./04-WORKFLOWS.md) | Ingestion, validation, cache, lifecycle events, tracking, geofence, stale/reconciliation |
| [05 - Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Role matrix, resource ownership, Admin permission codes, audit |
| [06 - Errors](./06-ERRORS.md) | Part 15 error codes and HTTP statuses |
| [07 - Testing](./07-TESTING.md) | Local test suite, regression suites and Postman/Newman commands |
| [08 - Validation](./08-VALIDATION.md) | GPS payload schema, ordering/duplicate rules, geofence verification result |
| [09 - Postman](./09-POSTMAN.md) | Folder structure, environment keys, runner and audit |
| [10 - What I Did](./10-WHAT-I-DID.md) | Delivered scope, integration decisions and boundaries |

## Quick summary

- **Driver ingestion:** `POST /driver/location` and `driver:location:update` share one pipeline.
- **Latest location:** persistent `DriverLocationState` is authoritative; Redis
  `driver:location:{driverId}` + `driver:location:meta:{driverId}` is the fast cache/TTL.
- **Part 14 integration:** validated coordinates are handed to Part 14 through
  `DispatchLocationIntegration`; Part 14 keeps `dispatch:drivers:geo` and availability.
- **Customer tracking:** `GET /rides/:rideId/tracking[/status]` and `ride:tracking:join/leave`
  return initial snapshots and live updates only for the owning Customer's active Ride session.
- **Geofence:** backend distance calculation + freshness/accuracy checks return the documented
  verification object; Part 13 makes the final `DRIVER_ARRIVED` transition.
- **History:** configurable ALL_VALID/SAMPLED/RIDE_ONLY/OFF strategy, dedupe key, retry queue and
  retention cleanup (Part 27 `DataRetentionPolicy` seam).
- **Operations:** stale detection, tracking-session cleanup, Redis reconciliation, monitoring
  endpoint and audit trails for sensitive access.
