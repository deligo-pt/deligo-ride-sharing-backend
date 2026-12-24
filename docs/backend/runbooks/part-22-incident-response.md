# Incident Response Runbook

## Every incident

| Field | Rule |
|---|---|
| **Severity** | `SEV1`: people cannot ride or pay, or data is lost or exposed. `SEV2`: one important function fails. `SEV3`: slower or partly degraded |
| **Owner** | The person on call until someone else takes over by name. One owner at a time. The rota is not decided yet |
| **Detection time** | Time of the first alert or report, not when work began. Write both down |
| **Impact assessment** | Who is affected, since when, how many Rides and payments, is data at risk |
| **Communication** | Tell operations at once for `SEV1` and `SEV2`, then every 30 minutes until it is over. Support answers Customers and Drivers with one agreed text. No names or personal data in chats |
| **Post-incident review** | Within 5 working days for `SEV1` and `SEV2`: timeline, cause, what helped, what did not, actions with an owner and a date. No blame |

Start with `/health/dependencies`, then the log. A user's `requestId` leads to the entry; its
`correlationId` leads to every job and event of the flow.

```text
Incident:           Severity:        Owner:
Detected at:        Began at:        Ended at:
Impact:
Actions (time, person, action):
Told (time, whom):
```

## Database outage

Usually `SEV1`. Alerts `DatabaseErrors`, `SlowQueries`; `/health/ready` answers 503 with `postgresql` `DOWN`.

- **Impact:** nothing can be requested, paid or changed. Trips continue on the road without updates.
- **Mitigate:** check the server, its disk and its connections. Too many connections: lower
  `DATABASE_POOL_MAX` or stop an instance. One slow query: find `db.slow_query`, end it. Fail over if
  there is a standby.
- **Recover:** the API connects again by itself. Data lost:
  [recover from a backup](./part-22-backup-and-recovery.md).
- **Then check:** `deligo_outbox_backlog` goes down; payments in review.

## Redis outage

`SEV1`. Alert `RedisUnavailable`; `/health/ready` answers 503 with `redis` `DOWN`.

- **Impact:** no dispatch, no live tracking, no sign-in codes, no jobs. Records in PostgreSQL are safe.
- **Mitigate:** check memory (`noeviction` refuses writes when full) and the server. Do not switch
  dispatch to a fallback: it refuses on purpose.
- **Recover:** processes connect again by themselves. If the data was lost, restart the workers and read
  what returns by itself in [backup and recovery](./part-22-backup-and-recovery.md#redis).

## Backend deployment failure

`SEV1` if the running version is affected, else `SEV3`. Alerts `ServiceDown`, `HighErrorRate`.

- **Impact:** compare the start of the errors with the `process.started` entries.
- **Mitigate:** [roll back](./part-22-deployment.md#roll-back) first, search for the cause afterwards. A
  process that ends at the start names the wrong variable in its last lines.
- **Recover:** correct, test on staging, release again.

## External provider outage

`SEV1` for Stripe, `SEV2` for SMS or maps, `SEV3` for e-mail and push. Alert `ProviderUnavailable`.

- **Impact:** see "What happens in an outage" in
  [Jobs & Reliability](../modules/Part-22/06-JOBS-AND-RELIABILITY.md#what-happens-in-an-outage).
- **Mitigate:** read the status page of the provider. The circuit closes by itself.
- **Payments:** never repeat a capture, refund or payout by hand. Its result may only be unknown; wait for
  the webhook or the reconciliation.
- **Recover:** check payments and refunds in review, and messages that people reported as missing.

## Security breach

Always `SEV1`. Tell the person responsible for data protection at once: a breach of personal data must be
reported to the authority (CNPD) within 72 hours after it became known (GDPR, article 33).

- **Impact:** which accounts, which data, since when. `securityEvent` in the log and the audit log help.
- **Mitigate:** suspend the accounts and end their sessions. Take a leaked key out of use at the
  provider. Changing `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` signs everyone out. **Do not change
  `DATA_ENCRYPTION_KEY`** without a plan: what it encrypted becomes unreadable.
- **Preserve:** copy logs, audit log and a database backup before anything is cleaned up.
- **Recover:** close the hole, deploy, replace every secret the attacker could have seen.

## Data corruption

`SEV1` if money or Rides are affected, else `SEV2`.

- **Impact:** find the first wrong record and what wrote it: `correlationId`, audit log, status history.
- **Mitigate:** stop the writer (roll back, or stop the workers). Make a backup of the present state.
- **Recover:** restore a backup from before into a **new** database, compare, and correct by a reviewed
  script. Ledgers are append-only: correct them with an adjustment, never by changing an entry.

## Storage failure

`SEV2`. `object-storage` is `DOWN` or `BUCKET_MISSING` in `/health/dependencies`.

- **Impact:** documents cannot be uploaded or opened. Rides and payments continue.
- **Mitigate:** check the service, its disk and keys. Reviews of documents wait.
- **Recover:** restore missing files from the copy or an earlier version. Open one document as a test.

## Queue backlog

`SEV2`, or `SEV3` while it shrinks. Alerts `QueueBacklog`, `OutboxBacklog`, `JobsFailing`,
`DeadLetterJobs`.

- **Impact:** late notifications, scheduled Rides that start late, expiries that are not applied.
- **Mitigate:** is a worker running (`job-queue` in `/health/dependencies`)? Are its jobs failing (the
  `job.failed` entries)? If both are fine, start another worker.
- **Recover:** correct the cause, then `npm run jobs:dead-letter` and run entries again with `retry`. Check
  first that a late run still makes sense.

## Regional infrastructure outage

`SEV1`. Everything in one region is gone.

- **Impact:** the whole platform. Tell people through a channel that is not in that region.
- **Mitigate:** follow the status page of the host. Moving takes longer than most outages: the owner
  decides, by the RTO once there is one.
- **Recover:** build the environment elsewhere, [recover the platform](./part-22-backup-and-recovery.md#recover-the-platform)
  from the copy outside the region, then change the DNS entry. Without such a copy this is not possible.
