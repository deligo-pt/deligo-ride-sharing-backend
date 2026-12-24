# Part 22 — System Architecture & Infrastructure

The parts every module runs on: health checks, logs, metrics and traces, provider calls, background
jobs, storage, containers, CI and CD, backups and recovery. It adds no business rule, permission or
domain event. The code is in `src/infrastructure/`, the files for operation in `infra/`.

**Metrics, traces, CI and CD are off by default**, because the tools and the hosting are open decisions.
Health checks, request ids, circuit breakers, job time limits and dead letter are always on.

| Document | Contents |
|---|---|
| [01 - Audit & Decisions](../../archive/Part-22/01-AUDIT-AND-DECISIONS.md) | Audit, fixed defects, open decisions (§31), gaps |
| [02 - Architecture](./02-ARCHITECTURE.md) | Processes, boundaries, database, Redis keys, sockets, scaling |
| [03 - Configuration](./03-CONFIGURATION.md) | Variables, environments |
| [04 - API Endpoints](./04-API-ENDPOINTS.md) | Health endpoints, request ids, errors, OpenAPI |
| [05 - Observability](./05-OBSERVABILITY.md) | Logs, metrics, traces, alerts, cost |
| [06 - Jobs & Reliability](./06-JOBS-AND-RELIABILITY.md) | Workers, dead letter, circuit breakers, outages, shutdown |
| [07 - Containers & Delivery](./07-CONTAINERS-AND-DELIVERY.md) | Docker, Compose, proxy, CI, CD, security |
| [08 - Testing & Postman](./08-TESTING.md) | Suites, load measurement, Postman folder |

Runbooks: [deployment](../../runbooks/part-22-deployment.md),
[backup and recovery](../../runbooks/part-22-backup-and-recovery.md),
[incident response](../../runbooks/part-22-incident-response.md).
