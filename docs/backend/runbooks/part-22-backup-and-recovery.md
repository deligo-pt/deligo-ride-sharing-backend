# Backup & Recovery Runbook

**To decide (Part 22 §31):** recovery time (RTO), recovery point (RPO), how often, how long, and in which
regions. Until then nothing runs on a schedule and nothing is deleted.

## PostgreSQL

```powershell
$env:BACKUP_PASSPHRASE = '<from the secret store>'
docker compose --profile backup run --rm backup                                    # make one, prints its name
docker compose --profile backup run --rm backup verify-backup.sh <file>            # prove that it restores
docker compose --profile backup run --rm backup restore.sh <file> <empty database> # restore
```

- A backup is one consistent dump, encrypted with AES-256, with a SHA-256 file. Without a passphrase none
  is written. **Without the same passphrase none can be read**: keep it in the secret store, not next to the
  backups.
- Files go to `BACKUP_DIR` (default `./backups`, ignored by git). Copy them to another account or
  location that only the people on call can read.
- `verify-backup.sh` restores into a temporary database, counts the tables, migrations, users and Rides,
  and drops it.
- `restore.sh` refuses a database that has tables, so it cannot overwrite data.
- `BACKUP_RETENTION_DAYS` deletes older files. `0` keeps all.

| Requirement | How |
|---|---|
| Automated | Run the first command from the scheduler of the host, at the agreed interval |
| Monitored | The command ends with an error code when it fails. Alert on that, and when the newest file is older than the interval |
| Point in time | Not possible with dumps. Use the WAL archive of a managed PostgreSQL, or pgBackRest |
| Tested | `verify-backup.sh` on every backup; a full recovery exercise every quarter |

### Recover the platform

1. Stop the API and the workers, so that nothing writes.
2. Create an empty database and restore the newest verified backup.
3. Run the `migration` image if the backup is older than the release.
4. Start with an empty Redis. Do not reuse the old one: its jobs belong to later data.
5. Point `DATABASE_URL` and `DIRECT_URL` to the new database. Start a worker, then the API.
6. Check `/health/dependencies`, a sign-in, a Ride and a payment.
7. Payments between the backup and the outage are missing here but exist at the provider. Reconcile them
   with the provider's report (Part 17) before payouts and settlements run.

## Redis

Redis holds no business record that PostgreSQL does not have. After a loss:

| Lost | Comes back |
|---|---|
| Positions, availability | With the next update of each Driver app |
| Recurring jobs | When a worker starts |
| Undelivered events | From `outbox_events` |
| Scheduled Rides | From the Ride table, by the recurring job, once they are due |
| Sign-in codes, rate limits | People ask for a new code; counters start at zero |
| Revoked access tokens | Not needed: a revoked session is refused by PostgreSQL |

Restart the workers after Redis lost its data, so that recurring jobs are registered again.

## Files

Object storage is not part of the database backup. On the storage service:

- turn on object versioning for both buckets;
- replicate them, or copy them to another location on a schedule;
- set retention only after the periods of Part 27 are decided;
- keep the private bucket private in the copy as well;
- test by restoring one document and opening it through its signed link.
