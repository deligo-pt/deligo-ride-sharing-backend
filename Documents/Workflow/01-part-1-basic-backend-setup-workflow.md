# Part 1 — Basic Backend Setup Workflow

> Derived from `src/app.ts`, `src/server.ts`, `src/config/*`, `src/middlewares/*`, `src/utils/*`,
> `src/modules/auth/*` and `prisma/schema/users.prisma`.

## Purpose & Scope

The foundation every other part builds on: HTTP server bootstrap, environment validation, database
(PostgreSQL/Prisma) and Redis connectivity, authentication (OTP, social, password), sessions and
token rotation/revocation, role-based access control, centralized error handling, file storage, and
the BullMQ worker process.

## Actors & Roles

| Actor | Role in Part 1 |
|---|---|
| `CUSTOMER` | code/social sign-in, sessions, password recovery. |
| `DRIVER` | sign-up (email+code), password sign-in, sessions. |
| `TVDE_OPERATOR` | sign-up, sign-in, sessions. |
| `FLEET_MANAGER` | sign-in (accounts are created by an Operator). |
| `ADMIN` / `SUPER_ADMIN` | password sign-in, create admin, sessions. |

## Preconditions

- `DATABASE_URL` (and optional `DIRECT_URL`) reachable; schema migrated.
- `REDIS_URL` reachable (session blacklist, geo, queues).
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` set (production refuses placeholders).
- `RUSTFS_*` for object storage; `SMTP_*`/`RESEND_API_KEY` for e-mail; `BULKGATE_*` for SMS;
  `FIREBASE_SERVICE_ACCOUNT_PATH` for push.
- Optional `SUPER_ADMIN_*` bootstrap credentials.

## Step-by-Step Flow

### Boot (`src/server.ts`, `src/app.ts`)

```
load .env → validate env (src/config/env.ts) → connect Prisma → verify Redis →
seed Super Admin (if configured) → mount routes → start HTTP + optional embedded worker
```

Production refuses to start when JWT secrets are placeholders/missing, SMTP/BulkGate are unset, or
`ADMIN_FRONTEND_URL` is localhost.

### Authentication

- **Customer OTP:** `POST /auth/customer/request-otp` → `verify-otp` → issue access + refresh
  tokens (refresh as an `rt_<portal>` HttpOnly cookie).
- **Social:** `POST /auth/google|facebook|apple` — token verified against provider keys.
- **Password:** `POST /auth/login` (shared), plus role-specific `/driver/login`, `/operator/login`,
  `/fleet-manager/login`, `/admin/login`.
- **Sign-up:** `POST /auth/{driver,operator}/signup` → `verify-otp` (email-only signup).
- **Refresh:** `POST /auth/refresh` (and legacy `/refresh-token`) rotates the refresh token.
- **Logout / sessions:** `POST /auth/logout`, `/auth/logout-all`, `GET /auth/sessions`,
  `DELETE /auth/sessions/:id`, `POST /auth/change-password`, forgot/reset password per role.

### Auth middleware (`src/middlewares/auth.ts`)

```
verifyAccessToken: verify HS256 → check jti blacklist (Redis) → isAccessTokenRevoked →
assertAccountUsable (DB: role unchanged, status usable, session live & not revoked)
authenticate → sets req.user
authorize(...roles) → roleSatisfies (SUPER_ADMIN implies ADMIN)
```

The database is the authority on identity, not the token.

### RBAC

Roles enforced at route level (`authorize`) and re-checked at service level for Operator-scope and
Fleet-Manager permission boundaries (Parts 2–8). `src/utils/roles.ts` implements `SUPER_ADMIN` ⇒
`ADMIN`.

### Error handling (`src/middlewares/errorHandler.ts`, `src/utils/errors.ts`)

`AppError` subclasses (`NotFoundError`, `UnauthorizedError`, `ForbiddenError`,
`ValidationError`, `ConflictError`, `BadRequestError`, …) map to a uniform envelope
`{ success, statusCode, message, errorSources }`. Unknown errors are logged to the `error_log` table
and redacted. `src/utils/catchAsync.ts` wraps async handlers.

## State Transitions

- **User account:** `ACTIVE ⇄ SUSPENDED`, `ACTIVE → DELETED`; blocked variants resolved via
  `src/utils/accountStatus.ts`.
- **Session:** `active → revoked` (`isRevoked`, `revokedReason`), or `rotated` (successor replaces,
  predecessor access tokens stay valid until expiry).
- **Access token:** valid → blacklisted (`blacklist:token:{jti}`) on logout/revocation.

## Side Effects / Hooks / Redis & Audit

- Redis: session blacklist (`blacklist:token:{jti}`), geo/availability (Parts 9–10), BullMQ queues.
- Session revocation is DB-backed and propagated to the access-token blacklist.
- OTP/SMS/BulkGate and e-mail sends are best-effort and logged.

## Failure & Edge-Case Handling

- Invalid/expired/blacklisted/revoked tokens → `401`.
- Role changed server-side → `401` ("Your access has changed").
- Session revoked/expired → `401`; a `ROTATED` session does not revoke its access tokens.
- Account blocked/suspended/deleted → `401` via `getAccountBlock`.
- Rate limiters (auth, refresh, account-security, upload/download) return `429`.
- Non-JSON auth bodies → `415` (`requireJsonBody`).

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| POST | `/api/v1/auth/customer/request-otp`, `verify-otp`, `resend-otp` | public |
| POST | `/api/v1/auth/google`, `facebook`, `apple` | public |
| POST | `/api/v1/auth/login`, `/verify-otp`, `/forgot-password`, `/reset-password` | public |
| POST | `/api/v1/auth/refresh`, `/refresh-token`, `/logout` | any |
| GET/POST/DELETE | `/api/v1/auth/sessions`, `/logout-all`, `/sessions/:id`, `/change-password` | any |
| POST | `/api/v1/auth/driver/signup`, `resend-otp`, `verify-otp`, `login`, `forget-password`, `reset-password` | public |
| POST | `/api/v1/auth/operator/*`, `/api/v1/auth/fleet-manager/*` | public |
| POST | `/api/v1/auth/admin/login`, `create`, `set-password`, `resend-invite`, `forget-password`, `reset-password` | admin/public |
| PATCH | `/api/v1/users/fcm-token` | any |
| GET/PATCH | `/api/v1/users/`, `/api/v1/users/:userId/status` | ADMIN |

> See `src/routes/index.ts` for the full mount table.
