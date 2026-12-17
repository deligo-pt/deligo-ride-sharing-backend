# 07 - Testing

All tests use isolated local throwaway PostgreSQL + local Redis (`scripts/helpers/local-only-env.ts`,
`isolated-redis-db.ts`) and never hosted/production databases.

## Part 15 suite

```bash
npm run prisma:generate
npm run type-check
npm run type-check:scripts
npm run build
npm run lint
npm run test:part15
```

`scripts/test-part15-location.ts` (18 checks) covers:

- valid GPS ingestion, state/latest persistence, Redis cache shape, Part 14 GEO/heartbeat, history,
  `location.updated` outbox payload without coordinates;
- invalid coordinates/timestamps, stale/old timestamps, accuracy/speed/heading bounds, duplicate,
  out-of-order, sequence conflict, latest-integrity protection, unauthorized roles/auth;
- tracking preference rules (active Ride cannot disable; disabled offline rejected);
- legacy `PATCH /rides/location` delegates through validated ingestion;
- Redis failure reports `cacheUpdated:false`, doesn't extend freshness; reconciliation rebuilds from
  authoritative DB state with remaining TTL, and missing freshness meta is fail-closed/rebuilt;
- stale detection marks state stale, emits `driver.location.stale`, removes Part 14 GEO/heartbeat,
  including offline active-Ride flow that continues tracking without GEO re-indexing;
- suspicious movement risk signals/events without auto-fraud; risk details no coordinates;
- Ride tracking session creation, initial HTTP snapshot/status, customer ownership;
- Socket.IO authenticated Driver update ack/error events;
- Customer socket join/initial snapshot/live updates/cross-customer denial/multi-instance publisher
  fan-out via existing Redis adapter; leave stops live broadcasts to that socket;
- reassignment revokes previous session/room (old Customer receives no updates), emits driver
  tracking start/stop socket events, completion revokes tracking, closes session and returns no
  last-known coordinates on terminal HTTP snapshot;
- geofence pickup verification inside/outside/stale/poor accuracy/unavailable/invalid pickup and
  exact response shape; Ride status unchanged;
- history strategy ALL_VALID, duplicate prevention, Admin history RBAC/audit, retention cleanup;
- Operator/Fleet Manager/Admin authorization, cross-operator denial, audit log creation;
- Admin monitoring and geofence create/list/update + audit;
- tracking session cleanup/orphan tracking Redis key reconciliation;
- monitoring counters and log/risk redaction of coordinates;
- offline/active-Ride policy (active-Ride tracking continues without re-indexing Part 14 GEO;
  operationally offline without an active Ride rejects new updates with `LOCATION_DRIVER_OFFLINE`).

## Whole-project regression commands

```bash
npm run test:part13
npm run test:part14
npm run test:dispatch-integration
npm run test:config-provider
npm run test:admin-primitives
npm run test:auth-pipeline
npm run test:maker-checker
npm run test:batch1-p0
npm run test:batch2-p0
npm run test:ride-p0
npm run test:ride-alignment
npm run test:identity-contract
npm run test:driver-eligibility
npm run test:driver-eligibility-management
npm run test:operator-multiplicity
npm run test:safety
npm run test:error-handler
```

## Postman / Newman

```bash
npm run postman:verify:part15
npm run test:postman:part15
npm run postman:verify:part13
npm run postman:verify:part14
npm run test:postman:part13
npm run test:postman:part14
npm run test:postman:full
```

Part 15 folder contains 19 requests / 37 assertions with zero saved example responses and zero
duplicate folder/request/environment keys. The Part 13 (46 requests / 48 assertions) and Part 14
(34 requests / 93 assertions) folders also run with the current Admin MFA/step-up test fixtures.
