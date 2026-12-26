# 07 - Containers & Delivery

## Images

| Target | Use |
|---|---|
| `runner` | API and worker (`node dist/worker.js`). User `node`, production packages only |
| `migration` | `prisma migrate deploy` |
| `builder` | Local development in Compose |
| `infra/backup` | Backup and restore |

`--build-arg RELEASE_VERSION=<commit>` ties an image to a commit: it is in the image label and in the log.
The application image has no secret, TypeScript source of the application, test or tool.

## Compose

For local work and small environments.

| Service | Networks | Published | Profile |
|---|---|---|---|
| `postgres`, `redis` | `data` | `127.0.0.1` only | - |
| `rustfs` | `data` | API port; console on `127.0.0.1` | - |
| `api` | `data`, `edge` | `API_PORT` | - |
| `worker`, `migration` | `data` | No | - |
| `nginx` | `edge` | `HTTP_PORT`, `HTTPS_PORT` | `proxy` |
| `prometheus` | `data` | `127.0.0.1` only | `monitoring` |
| `backup` | `data` | No | `backup` |

All long-running services of the platform have a memory limit; all but `rustfs` have a health check.
Recurring jobs need no scheduler container: BullMQ keeps the schedules in Redis.

**Changed:** PostgreSQL, Redis and the RustFS console used to be open to the network. Set
`INFRA_BIND_ADDRESS=0.0.0.0` only if another machine really needs them.

## Reverse proxy

`infra/nginx/nginx.conf` covers §21: redirect to HTTPS, TLS 1.2 and 1.3, WebSocket upgrade, timeouts, 20
requests per second and 50 connections per address, and a retry on another instance when one refuses the
connection or does not answer in time. A `POST` is never sent twice. A 503 of the API is passed on, because it can
mean a missing provider and says nothing about the instance. Add one `server` line per API instance. Put
`fullchain.pem` and `privkey.pem` in `TLS_CERT_DIR`.

Clients behind one shared address share its limits. The API trusts exactly one proxy
(`trust proxy = 1`); a second one in front, such as a CDN, needs a change there.

## CI (`.github/workflows/ci.yml`)

Checkout, install, types, lint, unit tests, integration tests, security checks, build, image. Integration
suites run in parallel, each group on its own empty database. The security checks are `pnpm audit` and a
scan of the image. A high or critical vulnerability of a package stops the run, and so does a critical one in
the image that has a fix.

It can be started by hand. Set the repository variable `CI_ENABLED=true` to run it on every pull request.

## CD (`.github/workflows/deploy.yml`)

Started by hand, never by a push. See the [deployment runbook](../../runbooks/part-22-deployment.md).

## Security checklist (§25)

| Requirement | State |
|---|---|
| Network isolation, private database and Redis, internal ports | Compose networks; the host must do the same |
| HTTPS | Reverse proxy or managed load balancer |
| Secrets | From the environment; validated, never logged, not in images |
| Container and dependency scans | CI |
| Audit log, MFA for administrators | Part 24 and `ADMIN_MFA_ENABLED` |
| Firewall, IAM with least privilege, OS updates, access to production | Hosting is not chosen: for whoever runs it. Rebuild the images monthly for OS updates |
