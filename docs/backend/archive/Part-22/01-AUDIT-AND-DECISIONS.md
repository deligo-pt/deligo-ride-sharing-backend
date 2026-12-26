# 01 - Audit & Decisions

The audit was made read-only, before any code was written.

## Already in place and kept

| Spec | What | Where |
|---|---|---|
| §2, §5 | Modular monolith: one API, one worker, one database | `src/modules/`, `src/server.ts`, `src/worker.ts` |
| §6 | Transactions, constraints, append-only ledgers, two-person approval | `prisma/`, Parts 13 to 21 |
| §8 | GEO index, availability, OTP, rate limits, dispatch that refuses to run without Redis | `src/utils/redis.ts`, `src/middlewares/rateLimiter.ts` |
| §9 | Socket sign-in, room checks, Redis adapter | `src/sockets/` |
| §10 | Transactional outbox, versioned events, inbox for consumers | `src/modules/events/` |
| §12 | `/api/v1`, response envelope, validation, pagination, idempotency keys | `src/routes/`, `src/middlewares/` |
| §14 | Private bucket, generated keys, signed links, type and size checks | `src/utils/private-storage.util.ts` |
| §15 | Multi-stage build, non-root user | `Dockerfile` |

## Defects found and fixed

| Finding | Effect | Fix |
|---|---|---|
| Two workers started when their file was imported | They ran in the API with `ENABLE_WORKER=false` | Start functions, one list in `src/queues/index.ts` |
| `server.close()` waited for open sockets | Every stop ended by force after 10 seconds, exit code 1 | Drain, close sockets, wait for requests and jobs |
| Two instances that started together created the same permission | One of them stopped | Startup data is written under one database lock |
| Only a job in Redis started a scheduled Ride | Lost together with Redis | The recurring Ride job queues a due Ride again |
| The stream `deligo:dispatch-events` had no limit | Redis memory grew for ever | Capped at about 100,000 entries |
| `.dockerignore` did not name the Firebase credentials file | It was sent to the build context | Added, with keys and certificates |
| Compose published PostgreSQL and Redis on every interface | Reachable from the network | Bound to `127.0.0.1` |
| Error rows and error answers had no request id | A report could not be matched to a log | `requestId` in the answer, the log and `error_logs` |
| 14 known high or critical vulnerabilities in dependencies | Among them denial of service in Engine.IO and `ws` | Updated; the lockfile has none left |

## Missing and added

Health endpoints, metrics, structured logs, traces, circuit breakers, job time limits, dead letter,
OpenAPI, CI and CD, reverse proxy, alert rules, encrypted backups, runbooks, and three indexes
(`users(role, status)`, `rides(createdAt)`, `error_logs(requestId)`). The other lookups named in §7
already had one.

## Decisions (spec §31)

| # | Question | State |
|---|---|---|
| 1, 2 | Express or NestJS; modular monolith | Express, modular monolith: what the code is |
| 6 | Socket.IO in the API or apart | In the API. The Redis adapter allows a separate gateway later |
| 7, 8 | BullMQ; a message broker | BullMQ, no broker. The outbox is the seam for one |
| 3, 4, 5 | Hosting, managed PostgreSQL, Redis model | **Open.** Everything is configured by URL. Deployment stops before it changes anything while `DEPLOY_ADAPTER` is unset |
| 9 | Object storage | **Open.** RustFS now; any S3 service fits `FileStorageProvider` |
| 10 | CI/CD platform | **Open.** GitHub Actions files exist, off until `CI_ENABLED` and `CD_ENABLED` are `true` |
| 11, 12 | Compose in production; Kubernetes | **Open.** Compose is for local work and small environments. No Kubernetes files |
| 13 - 18, 21 | Load, latency and availability targets | **Open.** `npm run test:load` measures and has no limits. Alert limits are starting points |
| 19, 20, 25 | RTO, RPO, retention, disaster recovery | **Open.** Backups are kept for ever (`BACKUP_RETENTION_DAYS=0`) |
| 22 | Monitoring and alerting tools | **Open.** Metrics are off (`INTERNAL_PORT=0`), traces are off (`TRACING_ENABLED=false`), Prometheus is an optional profile, alerts are not sent to anyone |
| 23, 24 | Budget, regions | **Open.** Nothing in code depends on them |

## Left to other Parts

| What | Part |
|---|---|
| Job execution tables, `/admin/jobs`, scheduler registry | 33 |
| Provider registry, credentials, limits per provider, `/admin/integrations/health` | 34 |
| Retention and deletion of personal data, expired sessions | 27 |
| Sending a failed e-mail, SMS or push message again (reminders already do) | 28 |

## Known gaps

- **Module cycles.** No file depends on itself through others, and a test keeps it so. Seen as folders,
  though, 36 modules still depend on each other in a circle, mostly through `settings`, `notification` and
  `ride`. Untangling them would change every Part and was not attempted.
- **Key names of §8.2** are suggestions. The real ones are listed in
  [02](../../modules/Part-22/02-ARCHITECTURE.md).
- **`cron-parser`** has one moderate advisory. The fix needs a version that BullMQ does not support yet;
  schedules come from code, not from users.
- The circuit state is kept per process and is lost on a restart.
