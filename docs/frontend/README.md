# Frontend Integration Guide

Everything a frontend developer needs to call the DeliGo TVDE ride-sharing backend: authentication, every API of every panel, and how errors look. It is written from the backend source code (routes, validation schemas, controllers and services). Where a response shape could not be confirmed from the code, the page says **"requires verification"** instead of guessing.

## Which document do I read?

| I am building the... | Read |
|---|---|
| Customer app / site | [CUSTOMER.md](CUSTOMER.md) |
| Driver app | [DRIVER.md](DRIVER.md) |
| TVDE Operator portal (licensed business) | [TVDE-OPERATOR.md](TVDE-OPERATOR.md) |
| Fleet Manager portal | [FLEET-MANAGER.md](FLEET-MANAGER.md) |
| Admin back office | [ADMIN.md](ADMIN.md) |
| Super Admin back office | [SUPER-ADMIN.md](SUPER-ADMIN.md) |

Everybody also reads:

- [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md) - sign-in, tokens, cookies, `X-Auth-Portal`, sessions, password recovery.
- [SHARED-RESOURCES.md](SHARED-RESOURCES.md) - APIs several panels use (rides, notifications, support, uploads, ...).
- [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md) - the error format and how to handle each status.
- [KNOWN-BACKEND-BEHAVIOURS.md](KNOWN-BACKEND-BEHAVIOURS.md) - a one-page index of backend behaviours that differ from what a client might assume, with links to the details.

Backend-side references: [../Auth.md](../Auth.md) (authentication architecture, in Bengali) and [../POSTMAN-AUTH-TESTING.md](../POSTMAN-AUTH-TESTING.md) (testing guide). If a frontend document and `Auth.md` ever disagree on a request/response shape, the source code wins - tell the backend team.

## Test it in Postman first

> **WARNING - do not run the whole collection with the Collection Runner (or `newman run` on the whole file).** It is a set of workflows, not a test suite that runs top to bottom. A blind sequential run will:
> - stop at every step that needs a **code you must supply** (`otp`: sign-up, password reset, administrator invitation) - the e-mail is not delivered to you locally, the code is in the server log;
> - **create and change accounts** (Driver, Operator and administrator sign-ups, invitations, promo codes, support tickets) and leave the data in your database;
> - **change account status** (*Block*, *Approve*, *Reject*, *Change a user's status*, *Logout from all devices*, *Change password*), so later requests may run as a suspended or signed-out account;
> - **need specific seed data and a specific signed-in role** at each step (one signed-in account at a time: a request of another panel returns `403`, and the Fleet Manager and Admin *boundary* requests are *expected* to return `403` or fail when run as the wrong role);
> - need a file chosen by hand in **Upload a single file** / **Upload several files** (Postman cannot ship a file inside the collection), and real provider tokens for the Google / Facebook / Apple sign-in.
>
> Run the **folder or workflow you are working on**, in the order its note gives, signed in as the right role.

Import `DeliGo Ride-Sharing API.postman_collection.json` and `DeliGo-TVDE-Local.postman_environment.json` from the repository root, select the environment, run **00 - Getting Started**, then sign in (folder **01 - Shared Authentication**). Each panel has its own folder with the requests in execution order. The reference tables in these documents list the matching Postman request for every endpoint.

### Port

**Match the port.** `baseUrl` and `serverUrl` must point at the port the backend really listens on (`PORT` in its `.env`). The two defaults differ:

| Where | Default |
|---|---|
| Backend: `.env.example` and the code default (`src/config/env.ts`) | `PORT=3000` -> `http://localhost:3000` |
| This Postman collection and environment (unchanged) | `5000` -> `http://localhost:5000` |

Out of the box they do **not** match. Pick one: set `PORT=5000` in the backend `.env`, **or** change the environment's `baseUrl` to `http://localhost:3000/api/v1` and `serverUrl` to `http://localhost:3000`. `baseUrl` ends with `/api/v1`; `serverUrl` has no path (only *Health check* uses it). A `connection refused` on *Health check* almost always means a port mismatch. Nothing here changes the backend port.

### Local test accounts

The development seed creates one account per role it can create. It writes to your **local** database only (it refuses a non-local `DATABASE_URL`) and deletes nothing:

```bash
npm run seed:dev        # or: pnpm run seed:dev   (NODE_ENV=development, migrations already applied)
```

The accounts and their passwords are defined in [`prisma/seed.dev.ts`](../../prisma/seed.dev.ts) and printed at the end of the run. **These documents never repeat a password: copy it from that output.** A password applies only to an account the seed *created*; an account that already existed keeps its old password.

| Seeded e-mail | Role | State | Use it for |
|---|---|---|---|
| `superadmin@deligo.test` | `SUPER_ADMIN` | Active | Sign in with `portal=admin`. The way to get an Admin: *Invite an administrator*. |
| `customer@deligo.test` | `CUSTOMER` | Active | Code sign-in (no password). In development the code for `@deligo.test` addresses is `123456`. |
| `driver.ready@deligo.test` | `DRIVER` | Active, KYC approved, vehicle approved, **active Operator association and vehicle assignment** | The ride flow (go online, accept, update status). Send its location first (*Update my live location*); the seed does not store one. |
| `driver.pending@deligo.test` | `DRIVER` | Pending, KYC under review | The Admin KYC review requests. |
| `operator.approved@deligo.test` | `TVDE_OPERATOR` | Active, application approved | The Operator panel after approval; it owns the ready Driver. |
| `fleet.pending@deligo.test` | `TVDE_OPERATOR` (the name is historical: it is **not** a Fleet Manager) | Pending, application under review | The Admin onboarding-review requests (approve / reject an Operator). |

The seed also creates the pricing rules, two zones and the promo code `WELCOME20` (20% off, capped at 5.00 EUR), so *Estimate fare*, *Request a ride* and *Validate a promo code* work.

**Roles with no seeded account** - prepare one yourself:

| Role | How to get a local test account |
|---|---|
| `ADMIN` | Sign in as the Super Admin and run **Invite an administrator** (`POST /auth/admin/create`, `role: ADMIN`) with an unused e-mail. With `NODE_ENV=development` and no SMTP credentials the server prints the invitation in its log (`inviteUrl`; the value after `token=`). Put it in `adminInviteToken` and run **Accept invitation - set password**, then sign in with `portal=admin`. |
| `FLEET_MANAGER` | **No API creates one** (see *Known gaps*). A Fleet Manager can sign in only with an **ACTIVE `OperatorMember` membership** of an Operator; without one the sign-in returns `403`. Create three rows in your **local** database by hand: a `User` (`role: FLEET_MANAGER`, `status: ACTIVE`, e-mail verified, a unique `referralCode`), a `CREDENTIALS` `Account` row holding a bcrypt hash of a password you choose, and an `OperatorMember` (`status: ACTIVE`, `tvdeOperatorId` of an approved Operator such as the seeded one). `mkUser` and `mkManager` in [`scripts/test-auth-review-fixes.ts`](../../scripts/test-auth-review-fixes.ts) show the exact fields. |
| New Driver / Operator | **Sign up** through the API (folder *01 - Shared Authentication*); the code is printed in the server log. A newly signed-up Driver has **no Operator association** (no API creates one), so it cannot go online until a row is created by hand, the way the seed does for `driver.ready@deligo.test` (see *Known gaps*). |


## The basics

| Topic | Rule |
|---|---|
| Base URL | `<server>/api/v1` (local: `http://localhost:<PORT>/api/v1`; the backend default is `3000`, the Postman files ship with `5000`: see [Port](#port)). The health check is **outside** it: `GET <server>/health`. |
| Format | JSON in and out. Auth endpoints accept **only** `Content-Type: application/json` (anything else is `415`). File uploads use `multipart/form-data`. |
| Authentication | `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes (`expiresIn: 900`). See [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md). |
| Refresh token | An HttpOnly cookie (`rt_<portal>`); never readable from JavaScript. Send requests to `/auth/*` with credentials (`fetch(..., { credentials: 'include' })`, axios `withCredentials: true`). |
| IDs | UUID strings in most places. Notification ids and SOS alert ids are opaque strings (the server only checks that they are not empty): treat every id as an opaque value and never parse or validate its format in the client. |
| Dates | ISO 8601 strings (UTC). |
| Success envelope | `{ "success": true, "statusCode": 200, "message": "...", "data": ..., "meta": ... }` (`meta` only on some lists). |
| Error envelope | `{ "success": false, "statusCode": 4xx, "message": "...", "code": "...", "errorSources": [{ "path": "...", "message": "..." }] }` |
| Language | Error and success `message` texts are English and meant for developers: translate by `code` / status in the UI. |
| CORS | Browser origins must be in the backend allow-list (`CORS_ORIGIN`, comma separated; outside production it defaults to `http://localhost:3000` and `http://localhost:5173`). Allowed request headers: `Content-Type`, `Authorization`, `X-Client-Platform`, `X-Platform`, `X-Auth-Portal`. |
| Rate limiting | Per IP on the whole API (120 requests/minute) and stricter on auth, uploads and ride requests. `429` from these request limits carries `Retry-After`; `429` from the verification-code limits (cooldown, hourly quota, wrong codes) does not. See [API-ERROR-HANDLING.md](API-ERROR-HANDLING.md#6-rate-limit-errors-429). |

## Pagination conventions (they are not uniform)

| Style | Where | Shape |
|---|---|---|
| `meta` | `GET /users`, `/rides`, `/promotions`, `/support/tickets`, `/kyc/pending` | `meta: { page, limit, total, totalPage }` next to `data` (`/kyc/pending` also has `totalPages`). Query: `page` (default 1), `limit` (default 20, max 100). |
| `data.pagination` | `GET /notifications`, `/drivers/me/history` | `data.pagination: { page, limit, total, totalPages }` (history adds `hasNextPage`, `hasPrevPage`; notifications also return `data.unreadCount`). Default `limit`: 20 for notifications, 10 for history. |
| None | vehicles, KYC document lists, recurring profiles, reviews, emergency contacts, active SOS alerts, pricing rules | The whole list is returned. |

Write one small helper that reads whichever style an endpoint uses.

## Panels and roles

| Panel | Role(s) | Sign-in | Portal header | Refresh cookie |
|---|---|---|---|---|
| Customer | `CUSTOMER` | e-mail/phone code, or Google / Facebook / Apple | (not used) | `rt_customer` |
| Driver | `DRIVER` | e-mail + password | `driver` | `rt_driver` |
| TVDE Operator | `TVDE_OPERATOR` | e-mail + password | `operator` | `rt_operator` |
| Fleet Manager | `FLEET_MANAGER` | e-mail + password | `operator` | `rt_operator` |
| Admin | `ADMIN` | e-mail + password | `admin` | `rt_admin` |
| Super Admin | `SUPER_ADMIN` | e-mail + password | `admin` | `rt_admin` |

## Known gaps and cautions

- **Fleet Manager and Operator management APIs do not exist yet.** There is no endpoint to appoint a Fleet Manager, associate a Driver with an Operator, assign a vehicle to a Driver, or list an Operator's drivers/vehicles. Eligibility *reads* these facts but the API cannot change them. The Fleet Manager panel therefore has no business API of its own today.
- Real-time features (live ride status, driver location, SOS desk, chat) use **Socket.IO** and are not covered here.
- Several response bodies are Prisma records whose full field list is not frozen; they are marked "requires verification" in the reference.
- Legacy routes still work, but new code must use the canonical routes. Only some of them are *deprecated* and send a `Deprecation` header (`/auth/fleet-manager/*` sign-up routes, `/auth/fleet-manager/login` for Operators, `/fleet/onboarding/*`); the others (for example `/auth/driver/login`) are supported aliases with no header. [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md#legacy-and-deprecated-routes) lists them all.
- A malformed JSON body answers `400 INVALID_JSON` (an oversized body `413 PAYLOAD_TOO_LARGE`; an unsupported charset or `Content-Encoding` `415 UNSUPPORTED_MEDIA_TYPE`); older backend builds answered `500`. Always send valid JSON.
- **Driver-Operator association (backend gap):** nothing in the API creates one, so a newly registered Driver can never become eligible without a manual database step. See [DRIVER.md](DRIVER.md#a-overview). The development seed creates one for `driver.ready@deligo.test`.
- Ride ownership answers differ per endpoint (`404` on reading, `403` on cancel / share / SOS); see [SHARED-RESOURCES.md](SHARED-RESOURCES.md#ride-ownership-which-status-you-get).
