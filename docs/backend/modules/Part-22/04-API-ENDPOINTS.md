# 04 - API Endpoints

## Health

Outside `/api/v1`, without sign-in or rate limit, never cached.

| Method | Path | Answers | For |
|---|---|---|---|
| `GET` | `/health/live` | 200 while the process runs | Restart decision |
| `GET` | `/health/ready` | 200, or 503 `SERVICE_NOT_READY` | Load balancer |
| `GET` | `/health/dependencies` | 200, or 503 when a critical dependency is down | People and dashboards |
| `GET` | `/health` | Same as `/health/live` | Existing clients |

| Dependency | Critical | `DEGRADED` or `DOWN` when |
|---|---|---|
| `postgresql`, `redis` | Yes | No answer within 2 seconds |
| `job-queue` | No | No worker is connected (`NO_WORKERS`) |
| `object-storage` | No | No answer, or `BUCKET_MISSING` |
| `platform-settings` | No | `CRITICAL_SETTINGS_UNSET` |
| `provider:<name>` | No | The last call did not reach it, or its circuit is not closed. `detail` is always the state: `CIRCUIT_CLOSED`, `CIRCUIT_OPEN` or `CIRCUIT_HALF_OPEN` |

`data.status` is `ready`, `degraded` or `unavailable`. `/health/ready` lists the critical dependencies and
the settings only, and is 503 from the moment a shutdown starts. Results are shared for 3 seconds. A
provider is judged by real traffic, so it appears after its first call. The report has no addresses and no
error texts; the bundled proxy still serves `/health/dependencies` to private networks only.

```json
{
  "success": true,
  "message": "Service is ready but degraded",
  "data": {
    "status": "degraded",
    "checkedAt": "2026-12-25T10:00:00.000Z",
    "dependencies": [
      { "dependency": "postgresql", "critical": true, "status": "UP", "latencyMs": 2 },
      { "dependency": "job-queue", "critical": false, "status": "DEGRADED", "detail": "NO_WORKERS", "latencyMs": 4 }
    ]
  }
}
```

## Request and correlation ids

| Header | Use |
|---|---|
| `X-Request-Id` | One request. Taken from the client if it has 8 to 128 letters, digits, `.`, `_`, `:` or `-`, else created |
| `X-Correlation-Id` | One flow over several requests, jobs and events. Defaults to the request id |
| `traceparent` | W3C trace id, continued when it is valid |

Every error body has `requestId`, equal to the header. The same id is in the log and, for a 5xx answer, in
`error_logs.requestId`. Events and jobs that a request creates carry its correlation id.

## Errors

| HTTP | Code | Meaning |
|---|---|---|
| 503 | `SERVICE_NOT_READY` | A critical dependency is down, or the instance is stopping |
| 503 | `PROVIDER_UNAVAILABLE` | An external provider is down and has no fallback. Nothing was sent |

## OpenAPI

`docs/backend/openapi/openapi.json` (OpenAPI 3.1) is generated from the live routes and their Zod schemas:
path, sign-in, parameters and body of every endpoint. Response data is described in the module documents.

```powershell
npm run openapi:generate   # after a route or schema changed
npm run openapi:verify     # fails when the file is out of date
```
