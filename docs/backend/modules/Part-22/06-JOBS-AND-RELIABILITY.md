# 06 - Jobs & Reliability

## Workers

`createWorker` gives every BullMQ worker the same behaviour:

| Topic | Behaviour |
|---|---|
| Correlation | Runs with the `correlationId` in its data, or `job-<id>` |
| Retries | Set by the queue: attempts and backoff |
| Time limit | `JOB_TIMEOUT_SECONDS`. The job fails and is not retried at once, because the first run may still be busy |
| Failure | After the last attempt a `job.failed` entry with `alert: true` |
| Metrics | Runs by outcome, duration, queue depth |

New worker: add `<name>.queue.ts` and `<name>.worker.ts` with `start<Name>Worker()`, and list it in
`src/queues/index.ts`. A handler must be safe to run twice. A job that calls a payment provider throws
`UnrecoverableError` when it does not know the outcome; reconciliation decides later (Part 17).

## Dead letter

A one-off job (scheduled Ride, location history, reminder delivery) that used up its attempts gets an entry
in the queue `dead-letter`: job id, queue, type, the ids in its data, reason, attempts, time, correlation id
and `recoveryStatus`. No other data is copied. Entries are kept for 30 days.

```powershell
npm run jobs:dead-letter                       # list
npm run jobs:dead-letter -- retry <entry id>   # run the original job again
```

In the container, which has no `ts-node`: `node dist/dead-letter.js` and
`node dist/dead-letter.js retry <entry id>`.

A job that was run again is marked `REQUEUED`. If it fails once more, its entry is `PENDING` again.

A failed job itself is kept for up to 7 days; after that it cannot be run again. A recurring job is
reported but not parked: its next run does the work. Failed outbox events are requeued by the relay.

## Provider calls

`callProvider` measures and traces a call and limits its time. After
`CIRCUIT_BREAKER_FAILURE_THRESHOLD` outages in a row the circuit opens: calls fail at once, without reaching
the provider, until one trial call succeeds. An outage is a timeout, a network error, a 5xx or a 429; a
refused request (other 4xx) is not. Nothing is retried here.

Stripe and expiry reminders are measured but never blocked. A capture or refund that was refused here
would be recorded as failed, and the reminder ledger has its own schedule.

## What happens in an outage

| Down | Behaviour |
|---|---|
| E-mail, SMS, push | The business action succeeds. Reminders are sent again from their ledger; other messages are logged as failed and stay in the in-app inbox |
| Maps | Mapbox, then OSRM, then straight-line distance |
| Redis | Not ready. Dispatch and rate-limited routes refuse (`FAIL_CLOSED`) instead of using stale data. Work continues when Redis is back |
| PostgreSQL | Not ready. Nothing is accepted that could not be stored |
| Payment provider | The payment stays open and is reconciled before anything is repeated |
| Object storage | Uploads and links fail; everything else works |
| Worker | Events and jobs wait and are worked off later |
| Socket.IO | Clients read the state over REST |

## Shutdown

On `SIGTERM` or `SIGINT`:

1. `/health/ready` answers 503. Requests are still served for `SHUTDOWN_DRAIN_SECONDS`.
2. New connections are refused, sockets are closed, requests in progress finish.
3. Workers finish their jobs.
4. Redis and PostgreSQL are closed. Exit code 0.

`SHUTDOWN_TIMEOUT_SECONDS` after the signal the process ends by force with exit code 1. Give the container a longer
grace period (Compose: 40 seconds). An unfinished job is picked up by another worker.
