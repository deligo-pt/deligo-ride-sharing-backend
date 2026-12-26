# 02 - Architecture

## Processes

| Process | Start | Does |
|---|---|---|
| API | `npm start` | HTTP, Socket.IO, and the workers when `ENABLE_WORKER=true` |
| Worker | `npm run start:worker` | Every BullMQ worker and the outbox relay |

Both can run several times. State is in PostgreSQL and Redis; a job, event or sweep that two instances
pick up at once is claimed by one. Startup data (permissions, settings, first Super Admin) is written
under the advisory lock `deligo:startup`, so instances may start together.

## `src/infrastructure/`

| Folder | Contents |
|---|---|
| `monitoring/` | Execution context, logger, metrics, traces, internal listener |
| `health/` | Checks and routes |
| `providers/` | `callProvider`, circuit breaker |
| `queue/` | `createWorker`, dead letter |
| `storage/` | `FileStorageProvider` and its S3 implementation |
| `lifecycle.ts`, `startup-lock.ts`, `in-time.ts` | Shutdown, startup lock, time limit of checks |

## Rules

`npm run test:part22:architecture` fails when one is broken.

- `src/config` depends on nothing, and only it reads `process.env`.
- Infrastructure does not import business modules, except the health and metrics reports.
- Modules do not import the application, its processes or its routes.
- No file depends on itself through others.
- A worker is made with `createWorker`, an external call with `callProvider`, and object storage is
  used only through `FileStorageProvider`.
- The schema changes by migration only, never by `prisma db push`.

## Database

One migration, `20261225090000_part22_infrastructure`, adds `error_logs.requestId` and
`error_logs.correlationId` and the indexes `error_logs(requestId)`, `users(role, status)` and
`rides(createdAt)`. It only adds. On a large `rides` or `users` table, creating the index blocks writes
while it runs: deploy at a quiet time.

`DATABASE_POOL_MAX` is per process. Keep (API instances + workers) × pool below the connection limit of
the server, with room for migrations and administrators.

## Redis keys

Redis holds nothing that cannot be rebuilt. PostgreSQL decides about money, eligibility and assignment.

| Key | Holds | Expires |
|---|---|---|
| `dispatch:drivers:geo` | GEO index of Drivers | With the freshness limit; stale members are removed on search and by a job |
| `dispatch:driver:heartbeat:<driverId>`, `dispatch:driver:available:<driverId>`, `driver:location:<driverId>` | Last sign of life, availability, position | Freshness limit |
| `location:*:<driverId>`, `ride:tracking:*` | Throttles, tracking sessions, last shared position | Minutes to one day |
| `auth:session:<id>`, `auth:otp:attempts:<id>`, `otp:*:<identifier>`, `auth:mfa-*` | Sign-in codes and attempts | Minutes |
| `rl:<limiter>:<id>` | Rate limit counters | Their window |
| `blacklist:token:<jti>` | Revoked access tokens | With the token |
| `bull:<queue>:*` | Queues, `dead-letter` included | Finished jobs by age and count |
| `deligo:domain-events`, `deligo:dispatch-events` | Streams of published events | About 100,000 entries |
| `socket.io#<db>*` | Messages between instances (Pub/Sub) | Not stored |

Set `maxmemory-policy noeviction`: evicting a queue or a lock loses work without an error.

## Sockets

An event raised by any process reaches the user on every instance through the Redis adapter. Long
polling needs a load balancer that sends a client to the same instance each time; WebSocket does not.
After a reconnect a client joins its rooms again and reads the current state over REST.

## When to scale

| Sign | Step |
|---|---|
| `deligo_nodejs_eventloop_lag_p99_seconds` or CPU of the API stays high | Another API instance |
| `deligo_queue_jobs{state="waiting"}` grows | Another worker |
| `deligo_db_connections` near the limit | A connection pooler, then a larger server |
| `deligo_db_slow_queries_total` grows | The query plan first, then an index |
| `deligo_socket_connections` limits the API | A dedicated Socket.IO gateway |

Read replicas, a broker, partitions and Kubernetes were not added: no measurement asks for them.
