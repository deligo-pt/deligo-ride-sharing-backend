# Deployment Runbook

How a release reaches an environment. The hosting is not chosen yet (Part 22 §31, 3), so the step that
replaces the running version is a script that whoever sets up the hosting provides.

## Set up once per environment

- [ ] Create the GitHub environment `staging` or `production`, with required reviewers for production.
- [ ] Environment secret `DATABASE_URL`: a direct connection of a role that may change the schema.
- [ ] Environment variable `PUBLIC_URL`, for example `https://api.example.com`.
- [ ] Environment variable `DEPLOY_ADAPTER`: path of an executable script in the repository. It must
      support `deploy <image>` and `rollback`, and return only when the change is complete.
- [ ] Repository variables `CI_ENABLED=true` and `CD_ENABLED=true`.
- [ ] Protect `main`: a review and a green CI run before a merge.
- [ ] Load balancer: `/health/ready` for routing, `/health/live` for restarts. WebSocket upgrade on, idle
      timeout below 65 seconds or `HTTP_KEEP_ALIVE_TIMEOUT_MS` above it.
- [ ] Container grace period longer than `SHUTDOWN_TIMEOUT_SECONDS`, which includes the drain time.

## Before every release

- [ ] CI is green for the exact commit.
- [ ] Every new migration was reviewed and ran on staging with a realistic amount of data.
- [ ] The schema change works with the version that runs now. Remove a column one release after the code
      stopped using it.
- [ ] New environment variables are set. A process with a wrong value does not start.
- [ ] A backup was made and [verified](./part-22-backup-and-recovery.md). Note its name.

## Release

1. In GitHub open Actions, Deploy, and start it with the environment and the name of the backup.
2. Approve it. The run validates the branch, builds, migrates, deploys, checks health and critical
   endpoints, and watches readiness for 5 minutes.
3. Look at the error rate, latency and `process.started` entries with the new release.

By hand, in the same order: build `runner` and `migration`, run the `migration` image, replace the
workers and the API instances one at a time, wait for `/health/ready` after each.

The summary of each run records result, commit, backup and person. The run log keeps the output of the
migration.

## Roll back

A run that fails during or after the deployment calls `<adapter> rollback`. One that fails before it, for example in
a migration, leaves the running version alone. By hand: start the image of the previous commit.

**The database is not rolled back.** Prisma has no down migrations, and some changes cannot be undone.

| Situation | Do |
|---|---|
| The code is wrong, the schema is fine | Previous image |
| A migration failed half-way | Correct the cause, `prisma migrate resolve --rolled-back <name>`, then deploy again |
| A migration was wrong | A new migration that repairs it. Never edit one that was applied |
| Data was destroyed | [Restore](./part-22-backup-and-recovery.md) into a new database and copy back what is missing |

The migration of Part 22 only adds two columns and three indexes. The version before it runs on the new
schema.
