# 03 - Configuration

Validated in `src/config/env.ts` when a process starts. A wrong value is named and stops the start.

| Key | Default | Meaning |
|---|---|---|
| `APP_ENV` | From `NODE_ENV` | `LOCAL`, `DEVELOPMENT`, `TEST`, `STAGING` or `PRODUCTION` |
| `RELEASE_VERSION` | `dev` | Set by the image build; in the start entry of the log |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `LOG_FORMAT` | `json` in production, else `pretty` | One JSON object per line, or plain text |
| `HTTP_REQUEST_TIMEOUT_MS` | `120000` | Longest time to receive a request |
| `HTTP_KEEP_ALIVE_TIMEOUT_MS` | `65000` | Must be longer than the idle timeout of the load balancer |
| `HTTP_MAX_CONNECTIONS` | `0` | Limit per API instance; `0` is none |
| `SHUTDOWN_DRAIN_SECONDS` | `5` in production, else `0` | Time to be taken out of the load balancer before closing |
| `SHUTDOWN_TIMEOUT_SECONDS` | `30` | After this the process ends by force. Includes the drain time and must be longer; at least 10 |
| `DATABASE_POOL_MAX` | `10` | Connections per process; at least 2 |
| `DATABASE_CONNECTION_TIMEOUT_MS` | `10000` | Wait for a free connection |
| `DATABASE_SLOW_QUERY_MS` | `500` | Slower queries are logged without their values; `0` is off |
| `INTERNAL_PORT` | `0` | Port of `/metrics` and the health routes; `0` is off |
| `INTERNAL_HOST` | `127.0.0.1` | Its address. `0.0.0.0` only inside a private network |
| `TRACING_ENABLED` | `false` | Write a log entry for every step of a request, job or event |
| `JOB_TIMEOUT_SECONDS` | `600` | Longest run of one job; `0` is no limit |
| `CIRCUIT_BREAKER_FAILURE_THRESHOLD` | `5` | Outages in a row that stop calls to a provider; `0` is off |
| `CIRCUIT_BREAKER_OPEN_SECONDS` | `30` | Pause before the next trial call |

Compose also reads `INFRA_BIND_ADDRESS`, `<SERVICE>_MEMORY_LIMIT`, `API_CPU_LIMIT`, `WORKER_CPU_LIMIT`,
`HTTP_PORT`, `HTTPS_PORT`, `TLS_CERT_DIR`, `PROMETHEUS_PORT`, `METRICS_RETENTION`, `BACKUP_DIR`,
`BACKUP_PASSPHRASE` and `BACKUP_RETENTION_DAYS`. Their defaults are in `docker-compose.yml`.

## Environments

`STAGING` and `PRODUCTION` need `NODE_ENV=production`. A live Stripe key is refused when `APP_ENV` is set
to anything but `PRODUCTION`. The rest is a duty of whoever sets an environment up:

| Separate for each environment | Variables |
|---|---|
| Database | `DATABASE_URL`, `DIRECT_URL` |
| Redis | `REDIS_URL`: a server of its own, or at least another database number |
| Buckets | `RUSTFS_BUCKET`, `RUSTFS_PRIVATE_BUCKET` and the storage keys |
| Secrets | `JWT_*`, `DATA_ENCRYPTION_KEY` |
| Providers | Stripe, BulkGate, Resend or SMTP, Firebase, Mapbox |
| Webhooks | One endpoint and one signing secret at each provider |

Do not copy production data into another environment without permission and protection. Keep secrets in the
secret store of the host, never in an image or in git.
