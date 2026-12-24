# 08 - Testing & Postman

The suites use a local database named `throwaway...`, an isolated Redis database and no real provider.

```powershell
npm run test:part22:architecture     # no database, no Redis data
npm run test:part22:infrastructure   # DATABASE_URL is a migrated throwaway database
npm run test:part22:deployment       # needs Docker; brings its own PostgreSQL and Redis
npm run test:load -- --trips=20 --updates=20
npm run test:postman:part22
npm run postman:verify:part22
npm run openapi:verify
```

| Suite | Covers |
|---|---|
| `test:part22:architecture` (@ARCH@) | Dependency direction, cycles, adapters, correlation, redaction, traces, circuit breaker |
| `test:part22:infrastructure` (@INFRA@) | Migrations, rollback, constraints, concurrency, indexes; expiry, GEO, stale members; retries, concurrency, time limit, dead letter; health, logs, metrics; sockets on two instances; outage of Redis and PostgreSQL; drain, restart, worker |
| `test:part22:deployment` (@DEPLOY@) | Image contents, configuration, Compose, migration, health and stop of the container, backup, restore, recovery |

The infrastructure suite starts the real API and worker as processes and cuts their connections with a
proxy, so no shared service is stopped. `test:part22` runs all three. `test:integration` leaves out the
deployment suite, because it needs Docker.

## Load measurement

`test:load` runs whole trips at the same time and prints count, p50, p95 and p99 of the seven workflows of
§30. A failed step fails the run. There are no limits until targets are decided (§31, 17 and 18). Numbers from
a developer machine say nothing about production: measure on staging.

## Postman

`22 - Part 22 System Architecture & Infrastructure`: 6 requests for the three health endpoints, request ids
and the error body. They need no sign-in and run against any server.
