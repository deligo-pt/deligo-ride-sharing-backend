# Part 14 - Ride Matching & Dispatch System

Backend documentation for Part 14: Redis GEO driver discovery, authoritative filtering/ranking,
durable dispatch sessions and offers, Driver offer APIs, atomic Part 13 assignment integration,
authorized reassignment, cancellation synchronization, durable dispatch start/outbox recovery,
maintenance jobs, admin inspection/retry/stop APIs and Socket.IO offer delivery.

Part 14 does **not** duplicate Part 13's Ride lifecycle/final assignment authority, EligibilityService,
PricingService, `RideOffer` table, `RideAssignment` table or stale-search terminal decision.

| Document | Contents |
|---|---|
| [01 - Database Schema](./01-DATABASE-SCHEMA.md) | DispatchSession, DispatchAttempt, DispatchHistory, DispatchEventOutbox, DomainEventInbox and RideOffer evolution |
| [02 - Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | All 10 business-decision keys and operational settings |
| [03 - API Endpoints](./03-API-ENDPOINTS.md) | Exact Driver/Admin endpoints, compatibility adapters, Socket.IO events and errors |
| [04 - Workflows](./04-WORKFLOWS.md) | Discovery, ranking, offer lifecycle, assignment, reassignment, cancellation, recovery and outbox |
| [05 - Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Driver ownership, Admin authorization, socket rooms, Operator/Fleet boundary |
| [06 - Errors](./06-ERRORS.md) | Part 14 error codes and HTTP status mapping |
| [07 - Testing](./07-TESTING.md) | Automated suite, Postman runner and verification |
| [08 - Validation](./08-VALIDATION.md) | Request/state validation rules and invariants |
| [09 - Postman](./09-POSTMAN.md) | Collection folder, environment keys and runner |
| [10 - What I Did](./10-WHAT-I-DID.md) | Delivered scope, integration fixes and boundaries |

## Quick summary

Part 13 commits a Ride in `SEARCHING` and emits durable lifecycle events. Part 14 discovers nearby
online Drivers through Redis GEO, verifies every candidate against PostgreSQL and the centralized
EligibilityService, creates a unique DispatchSession, sends time-limited persistent RideOffers,
coordinates Driver accept/reject/timeout and invokes Part 13's atomic assignment service for the
single winning Driver. Redis is a discovery/performance layer only; database constraints, guarded
session/offer transitions and Part 13's assignment transaction remain authoritative.
