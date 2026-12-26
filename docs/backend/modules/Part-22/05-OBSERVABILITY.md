# 05 - Observability

## Logs

With `LOG_FORMAT=json` every line of the API and the worker is one JSON object on standard output. Send it to
any log store.

| Field | Meaning |
|---|---|
| `timestamp`, `level`, `service`, `environment` | When, how bad, which process |
| `event` or `message` | What happened |
| `correlationId`, `requestId`, `traceId`, `spanId` | Which flow |

| Event | Written when |
|---|---|
| `http.request` | A request ended: method, route, status, duration, user id and role. `securityEvent` is `UNAUTHENTICATED`, `ACCESS_DENIED` or `RATE_LIMITED`. Health checks are left out |
| `db.slow_query` | A query took longer than `DATABASE_SLOW_QUERY_MS`. The statement without its values |
| `provider.outage`, `provider.circuit` | A provider failed; its circuit changed |
| `job.failed`, `job.dead_letter_failed`, `job.dead_letter_retried` | A job gave up; follow-up |
| `metrics.collect_failed` | A source of a metric did not answer |
| `process.started`, `process.shutdown_*` | Deployment events, with the release |
| `trace.span` | Tracing is on |

Passwords, tokens, names, e-mail addresses, phone numbers, documents and signed links are removed by field
name and by pattern (`src/utils/redact.ts`). Queries, bodies and headers are never logged.

## Metrics

Set `INTERNAL_PORT`; Prometheus reads `/metrics` of the API and the worker there. The port is separate so
that it can stay private.

| Needed by §22.2 | Metric (`deligo_…`) |
|---|---|
| Request count, error rate | `http_requests_total{method,route,status}` |
| Request latency | `http_request_duration_seconds` |
| Database connections, query latency | `db_connections{state}`, `db_query_duration_seconds`, `db_slow_queries_total`, `db_errors_total` |
| Redis memory and latency | `redis_memory_bytes`, `redis_latency_seconds` |
| Queue depth, failed jobs | `queue_jobs{queue,state}`, `jobs_total{queue,outcome}`, `job_duration_seconds`, `dead_letter_jobs_total`, `outbox_backlog{status}`, `outbox_events_total` |
| Socket.IO connections | `socket_connections` |
| Dispatch latency | `dispatch_assignment_duration_seconds` |
| Payment failures | `payment_counter{counter}` |
| Provider availability | `provider_available{provider}`, `provider_requests_total{provider,operation,outcome}`, `provider_request_duration_seconds` |
| CPU and memory | `process_cpu_seconds_total`, `process_resident_memory_bytes`, `nodejs_*` |

A label holds names and codes, never an id. A source that does not answer within 2 seconds has no value in that
answer, so an old one never hides an outage. A job that ran out of time counts as `timed_out` and as `failed`.

## Traces

With `TRACING_ENABLED=true` each step is a `trace.span` entry: `http.server`, `db.query`, `provider.call`,
`job.process` and `event.consume`. Entries of one flow share `traceId`; `parentSpanId` gives the order. This
writes one line per query, so use it for a while and not permanently. An exporter for a tracing product
can replace `src/infrastructure/monitoring/tracing.ts` once a tool is chosen.

## Alerts

`infra/prometheus/alerts.yml` has ten rules, each with the name of its procedure in the
[incident runbook](../../runbooks/part-22-incident-response.md). Start Prometheus with
`docker compose --profile monitoring up -d`. No receiver is configured.

## Cost

| Cost | Watch |
|---|---|
| Maps, SMS, e-mail, push, Stripe | `increase(deligo_provider_requests_total[30d])` by provider, against the price list of the contract |
| Database and backups | Size of `outbox_events`, `error_logs`, `driver_location_history` and the backup folder |
| Redis | `deligo_redis_memory_bytes` |
| Logs | Volume by `event`; raise `LOG_LEVEL` or turn traces off |
| Hosting | CPU and memory against the limits in Compose |

Alert on twice the usual provider volume once the usual volume is known. Review unused resources, worker
concurrency and intervals of recurring jobs every quarter.
