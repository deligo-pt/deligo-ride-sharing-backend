# Running the test scripts safely

The scripts under `scripts/` create and delete real rows. `.env` normally points at a hosted
database, so **nothing that writes data may run against it.** The rules below are enforced in code,
not by convention.

## Three tiers

| Command | What it needs | What it can touch |
| --- | --- | --- |
| `npm test` (= `npm run test:safe`) | Nothing | Nothing. No database, no Redis, no network. |
| `npm run test:integration` | A **throwaway** local PostgreSQL and a local Redis | Only those two. |
| `npm run test:optin-db` | One throwaway local database per script, named in a variable | Only that database. |

`npm run test:all` runs all three.

`npm test` is safe to run anywhere: `scripts/test-safety.ts` fails the build if `npm test` ever
reaches a script that opens a database or Redis, if a script is not classified, or if an integration
script does not start with the guard.

## The guard (integration scripts)

Every integration script starts with `import './helpers/local-only-env'` (or `isolated-redis-db`,
which loads it first and pins Redis to database 14). Before anything under `src/` is imported it
refuses to run unless:

- `NODE_ENV` is `development` (never `production`);
- `DATABASE_URL` (and `DIRECT_URL`, if set) is a `postgresql://` URL on `localhost` or `127.0.0.1`
  **and names a database starting with `throwaway`**: a database that merely lives on localhost is
  not accepted;
- `REDIS_URL` is on `localhost` or `127.0.0.1`.

After it passes, nothing leaves the machine: axios calls, `fetch` to any non-local host, S3/RustFS
commands and Firebase push sends all throw (and are counted in `network`), and mail and SMS
credentials are blanked. `scripts/test-safety.ts` proves each of these in child processes with
made-up addresses and `DOTENV_CONFIG_PATH=/dev/null`.

## Setting up a throwaway database

```bash
docker run -d --rm --name throwaway-pg -e POSTGRES_PASSWORD=throwaway \
  -e POSTGRES_DB=throwaway_deligo -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data postgres:16
docker run -d --rm --name throwaway-redis -p 127.0.0.1:56379:6379 redis:7-alpine
```

Put the variables in a file that is **not** your real `.env`, and point dotenv at it:

```bash
# /path/to/throwaway.env  (made-up secrets are fine)
NODE_ENV=development
DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55432/throwaway_deligo
DIRECT_URL=postgresql://postgres:throwaway@127.0.0.1:55432/throwaway_deligo
REDIS_URL=redis://127.0.0.1:56379/14
JWT_SECRET=<32+ characters>
JWT_REFRESH_SECRET=<32+ characters>
RUSTFS_ENDPOINT=http://rustfs.invalid:9000
RUSTFS_ACCESS_KEY=fake
RUSTFS_SECRET_KEY=fake
RUSTFS_BUCKET=throwaway-bucket
GOOGLE_CLIENT_ID=local-test-client-id
```

```bash
export DOTENV_CONFIG_PATH=/path/to/throwaway.env
npx prisma migrate deploy      # applies the existing migrations to the throwaway database only
npm run seed:dev               # needed by test:auth-hardening and test:aliases
npm run test:integration
```

`prisma.config.ts` and every script read `DOTENV_CONFIG_PATH`, so `.env` is never loaded. Do not run
`migrate` or `seed:dev` with a `DATABASE_URL` you have not looked at first.

## Cleaning up after tests that write history tables (Phase 3)

`driver_operator_association_events`, `driver_operator_contract_acceptances` and
`driver_operator_contracts` are **immutable history**. Database triggers reject UPDATE, DELETE and
TRUNCATE on them (the only exception is the foreign key's own `ON DELETE SET NULL` of an event's
`actorUserId`). A row-level DELETE trigger alone would not stop TRUNCATE, because TRUNCATE does not
visit rows; that is why each table also has a statement-level `BEFORE TRUNCATE` trigger. Every
foreign key into these tables is RESTRICT, so an association, contract, invitation or user that is
referenced by history cannot be deleted either. That is deliberate, and it means the usual
"delete what I created" cleanup cannot work for a suite that writes them.

The approved strategy is therefore to **throw the whole database away, not to clean it**:

- every database-backed suite that writes these tables runs against its **own disposable local
  database** whose name starts with `throwaway` (the guard already refuses anything else), and the
  database, or the container that holds it, is **dropped after the suite**;
- never disable a trigger (`ALTER TABLE ... DISABLE TRIGGER`), never set
  `session_replication_role = replica`, never drop a trigger or foreign key, and never TRUNCATE
  these tables, not even in a throwaway database, because a test that bypasses a guard proves
  nothing about it;
- never delete history rows in a shared database; a shared test database must not be used by these
  suites at all;
- pure policy tests (like `test-kyc-policy`) need no database and stay in `npm test`.

```bash
# one disposable database per suite, e.g. throwaway_assoc_a1b2c3
docker exec throwaway-pg psql -U postgres -c "create database throwaway_assoc_a1b2c3"
DATABASE_URL=postgresql://postgres:throwaway@127.0.0.1:55432/throwaway_assoc_a1b2c3 \
DIRECT_URL=$DATABASE_URL  npx prisma migrate deploy     # DOTENV_CONFIG_PATH set as above
# ... run the suite ...
docker exec throwaway-pg psql -U postgres -c "drop database throwaway_assoc_a1b2c3 with (force)"
```

Current state, stated plainly: `npm run test:integration` still runs all the existing scripts
against **one** shared throwaway database, and no existing script writes these tables, so nothing
needs to change yet. The per-suite create, migrate and drop lifecycle above is a manual procedure
today; the first suite that writes these tables must get a small helper that does it (create a
`throwaway_*` database, `migrate deploy`, run, `drop database ... with (force)`, also on failure)
and must be classified in `scripts/test-safety.ts` as usual. Until that helper exists, do not run
such a suite against the shared database.

## Opt-in database scripts (Part 11 expiry reminders)

`test:expiry-reminder-{sql,ledger,sources,recipients,reconciler}` never read `.env`. Each needs its
own variable (`EXPIRY_REMINDER_*_TEST_URL`) naming a local database; the reconciler also requires a
name starting with `throwaway`. See the header of each script.

## Where each old `npm test` script went

`npm test` used to run six scripts, five of them unguarded. Nothing was dropped:

| Script | Now |
| --- | --- |
| `test-rustfs` | `npm test` (no infrastructure; fake host, stubbed middleware) |
| `test-driver-auth` | `test:integration`, **rewritten** for the current signup flow |
| `test-auth-e2e` | `test:integration`, **rewritten** for the current driver routes |
| `test-admin-auth`, `test-google-auth`, `test-social-auth` | `test:integration`, now guarded |

## Known failures that predate the guard

`test-admin-auth` and `test-social-auth` fail on assumptions the application no longer makes. They
are last in `test:integration` so they cannot hide other results.

- `test-admin-auth`: logs a customer in with a password (`POST /auth/login` with no portal header).
  Customers sign in with a one-time code.
- `test-social-auth`: expects a social sign-in to a `PENDING_VERIFICATION` customer to be refused;
  the service now treats a verified social identity as proof of the e-mail and activates it. Which
  behaviour is intended is a product decision, so the script was not changed.

## Driver KYC tests

| Script | Covers |
| --- | --- |
| `test-kyc-policy` (`npm test`) | The transition rules, as a pure function |
| `test-kyc-transitions` | Every review route, reviewer/timestamp, reasons, races, Operator regression |
| `test-kyc-suspension` | Block/unblock round trips, missing snapshots, the admin status route |
