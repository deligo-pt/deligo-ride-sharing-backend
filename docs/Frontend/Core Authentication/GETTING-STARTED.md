# Getting Started

## Navigation

- Backend Overview
- Base URLs and Environment Configuration
- API Request Conventions
- Pagination Conventions
- Authentication Overview
- Panels and Roles
- Local Development and Test Accounts
- Postman Collection
- Known Gaps and Cautions

Related Documentation: Frontend Integration Guide, Authentication and Roles, API Error Handling, Real-time Communication (Socket.IO), Known Backend Behaviours, Common Workflows.

## Backend Overview

DeliGo is a TVDE (licensed ride-hailing) backend for Portugal. One API serves six kinds of users through separate panels.

| Part | Technology | What the frontend sees |
|---|---|---|
| HTTP API | Node.js, Express | JSON over REST under `/api/v1`. |
| Database | PostgreSQL through Prisma | Records, enums and ids as described in the module pages. |
| Cache, queues, live driver index | Redis | Driver search, scheduled ride jobs, rate limits and verification codes. Not visible to the frontend. |
| Real-time | Socket.IO | Live ride status, location, chat, notifications. See Real-time Communication (Socket.IO). |
| Files | Upload API | Two-step uploads: upload a file, then send its URL. See File Upload. |
| Validation | zod schemas | `422 VALIDATION_ERROR` with a list of field errors. |

**Modules**

| Module page | Covers |
|---|---|
| User and Profile | Profile, contacts, user administration, administrator invitations. |
| Driver and KYC | Driver dashboard, eligibility, KYC submission and Admin review. |
| Vehicle Management | Operator/Fleet Manager vehicle management, document versions, expiry, Admin review. |
| Ride Management | Search, request, accept, status, cancel, share. |
| Fare and Pricing | Fare estimate and pricing rules. |
| Recurring Rides | Repeating ride profiles. |
| Operator Onboarding | Operator application. |
| Fleet Management | Driver–Operator associations, Fleet Manager permissions and assignments. |
| Promotions and Coupons | Promo codes. |
| Notifications | Inbox, push token, broadcast. |
| Safety and SOS | SOS alerts and emergency contacts. |
| Reviews and Ratings | Ride reviews. |
| Support | Tickets. |
| Finance and Ledger | Admin ledger summary. |
| Analytics | Dashboard, trends, CSV export. |
| File Upload | Single and multiple uploads. |

## Base URLs and Environment Configuration

| Item | Value |
|---|---|
| API base URL | `<server>/api/v1`. Local example: `http://localhost:3000/api/v1`. |
| Health check | `<server>/health`. It is **outside** `/api/v1`. |
| Socket.IO URL | `<server>`, the same host and port. |
| Default port | `3000` (`PORT`, in the backend `.env` and the code default). |

Production and staging hosts are not defined in the backend repository (Needs backend confirmation: ask the backend team for the URLs).

**Suggested frontend configuration (recommendation)**

| Setting | Example | Use |
|---|---|---|
| `API_BASE_URL` | `https://api.example.com/api/v1` | All REST calls. |
| `SERVER_URL` | `https://api.example.com` | Health check and Socket.IO. |
| Portal | `driver`, `operator` or `admin` | Value of `X-Auth-Portal`, hard-coded per app. |

**Backend settings that affect the frontend**

| Setting | Effect |
|---|---|
| `NODE_ENV` | `development`, `production` or `test`. When it is not set, the backend runs as `production`. Development-only shortcuts (the fixed sign-in code) are active only when it is explicitly `development`. |
| `CORS_ORIGIN` (or `ALLOWED_ORIGINS`) | Comma-separated browser origins that may call the API and Socket.IO. When empty, production allows none, and other environments allow `http://localhost:3000` and `http://localhost:5173`. A browser app on any other origin gets CORS errors until its origin is added. |
| `PORT` | The listening port. |

Currency: amounts are returned as numbers without a currency field. The backend wallet code uses `USD`, while product text mentions `EUR`. Needs backend confirmation which currency the UI must show.

## API Request Conventions

| Topic | Rule |
|---|---|
| Format | JSON in and out (`Content-Type: application/json`). Auth endpoints accept **only** JSON (anything else is `415`). File uploads use `multipart/form-data`. |
| Body size | JSON bodies are limited to 10 MB. Larger bodies answer `413 PAYLOAD_TOO_LARGE`. |
| Malformed JSON | `400 INVALID_JSON`. An unsupported charset or `Content-Encoding` answers `415 UNSUPPORTED_MEDIA_TYPE`. |
| Authentication | `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes (`expiresIn: 900`). |
| Refresh token | An HttpOnly cookie (`rt_<portal>`). Send requests to `/auth/*` with credentials (`fetch` with `credentials: 'include'`, axios `withCredentials: true`). |
| Request headers | `Content-Type`, `Authorization`, `X-Auth-Portal` (password sign-in and recovery), `X-Client-Platform` and `X-Platform` (native apps). These are the only headers the CORS rules allow. |
| IDs | UUID strings in most places. Notification ids and SOS alert ids are opaque strings. Treat every id as an opaque value and never parse or validate its format in the client. |
| Dates and times | ISO 8601 strings in UTC. **Requests accept only the `Z` form** (for example `2026-12-05T09:30:00.000Z`). An offset such as `+01:00` is rejected with `422`. Responses use the same form. |
| Numbers | Money and distance values can arrive as numbers or as decimal strings. Parse them as numbers before arithmetic. |
| Success envelope | `{ "success": true, "statusCode": 200, "message": "...", "data": ..., "meta": ... }`. `meta` is present only on some lists. |
| Error envelope | `{ "success": false, "statusCode": 4xx, "message": "...", "code": "...", "errorSources": [{ "path": "...", "message": "..." }] }`. See API Error Handling. |
| Language | `message` texts are English and meant for developers. Translate in the UI by `code` and status. |
| Unknown request fields | Request bodies are validated with zod. Unknown fields are ignored unless a page says otherwise. |
| Rate limiting | Per IP on the whole API (120 requests per minute), and stricter limits on authentication, uploads and ride requests. `429` from request limits carries a `Retry-After` header. `429` from verification-code limits (cooldown, hourly quota, wrong codes) does not. See API Error Handling. |

## Pagination Conventions

Pagination is **not uniform**. Write one small helper that reads both styles.

| Style | Where | Shape |
|---|---|---|
| `meta` | `GET /users`, `/rides`, `/promotions`, `/support/tickets`, `/kyc/pending` | `meta: { page, limit, total, totalPage }` next to `data` (`/kyc/pending` also has `totalPages`). Query: `page` (default 1) and `limit` (default 20, max 100). |
| `data.pagination` | `GET /notifications`, `/drivers/me/history` | `data.pagination: { page, limit, total, totalPages }`. History adds `hasNextPage` and `hasPrevPage`. Notifications also return `data.unreadCount`. Default `limit`: 20 for notifications, 10 for history. |
| None | Vehicles, KYC document lists, recurring profiles, reviews, emergency contacts, active SOS alerts, pricing rules | The whole list is returned. |

## Authentication Overview

| Topic | Summary |
|---|---|
| Customers | No password. A 6-digit code by e-mail or SMS, or Google, Facebook or Apple sign-in. The first successful code creates the account. |
| Drivers and Operators | Sign up with e-mail, password and a code. Sign in with e-mail and password. The account stays `PENDING_VERIFICATION` until an Admin approves it, and it can use its onboarding APIs meanwhile. |
| Fleet Managers | Cannot sign up. Sign in only with an active membership of an Operator. |
| Admins and Super Admins | Cannot sign up. Invited by an Admin or a Super Admin. |
| Portals | Password sign-in needs `X-Auth-Portal`: `driver`, `operator` or `admin`. The Operator and the Fleet Manager share `operator`. |
| Tokens | Access token (15 minutes) in memory, refresh token in an HttpOnly cookie, rotated on each refresh. |
| Sessions | Each sign-in creates a session. Logout, password change, suspension and revocation end sessions and disconnect their sockets. |

Details, request bodies and all endpoints are in Authentication and Roles.

## Panels and Roles

| Panel | Role(s) | Sign-in | Portal header | Refresh cookie |
|---|---|---|---|---|
| Customer | `CUSTOMER` | E-mail or phone code, or Google, Facebook, Apple | not used | `rt_customer` |
| Driver | `DRIVER` | E-mail and password | `driver` | `rt_driver` |
| TVDE Operator | `TVDE_OPERATOR` | E-mail and password | `operator` | `rt_operator` |
| Fleet Manager | `FLEET_MANAGER` | E-mail and password | `operator` | `rt_operator` |
| Admin | `ADMIN` | E-mail and password | `admin` | `rt_admin` |
| Super Admin | `SUPER_ADMIN` | E-mail and password | `admin` | `rt_admin` |

Panel guides: Customer Panel Guide, Driver Panel Guide, TVDE Operator Panel Guide, Fleet Manager Panel Guide, Admin Panel Guide, Super Admin Panel Guide.

## Local Development and Test Accounts

The development seed creates one account per role it can create. It writes to your **local** database only (it refuses a non-local `DATABASE_URL`) and deletes nothing.

```bash
npm run seed:dev        # or: pnpm run seed:dev   (NODE_ENV=development, migrations already applied)
```

The accounts and their passwords are defined in `prisma/seed.dev.ts` in the backend repository and printed at the end of the run. **These documents never repeat a password: copy it from that output.** A password applies only to an account the seed *created*; an account that already existed keeps its old password.

| Seeded e-mail | Role | State | Use it for |
|---|---|---|---|
| `superadmin@deligo.test` | `SUPER_ADMIN` | Active | Sign in with `portal=admin`. Use it to invite an Admin. |
| `customer@deligo.test` | `CUSTOMER` | Active | Code sign-in (no password). In development the code for `@deligo.test` addresses is `123456`. |
| `driver.ready@deligo.test` | `DRIVER` | Active, KYC approved, vehicle approved, active Operator association and vehicle assignment | The ride flow (go online, accept, update status). Send its location first, the seed does not store one. |
| `driver.pending@deligo.test` | `DRIVER` | Pending, KYC under review | The Admin KYC review. |
| `operator.approved@deligo.test` | `TVDE_OPERATOR` | Active, application approved | The Operator panel after approval. It owns the ready Driver. |
| `fleet.pending@deligo.test` | `TVDE_OPERATOR` | Pending, application under review | The Admin Operator review. The name is historical: it is **not** a Fleet Manager. |

The seed also creates the pricing rules, two zones and the promo code `WELCOME20` (20% off, capped at 5.00), so the fare estimate, ride request and promo validation work.

**Roles with no seeded account**

| Role | How to get a local test account |
|---|---|
| `ADMIN` | Sign in as the Super Admin and call *Invite an administrator* with an unused e-mail. In development without SMTP credentials the server prints the invitation link in its log (the value after `token=`). Send that token to *Accept invitation - set password*, then sign in with `portal=admin`. |
| `FLEET_MANAGER` | The local seed creates `fleet.manager@deligo.test` with an `ACTIVE` membership of the approved dev Operator and all association permissions. No API creates a membership; for another account, add the user/account and an `operator_members` row in your **local** database. `scripts/test-auth-review-fixes.ts` shows the exact fields. |
| New Driver or Operator | Sign up through the API. The code is printed in the server log. A newly registered Driver has no association: an Operator/Fleet Manager invites it through `POST /operator/associations`, the Driver accepts from `/drivers/me/associations`, and the Operator confirms. |

## Postman Collection

The `postman/` folder contains the Postman collections and environments. The scoped Registration & Approval collection (`DeliGo Ride-Sharing API.postman_collection.json`, named **Registration & Approval`) and its environment (`DeliGo-TVDE-Local.postman_environment.json`) cover registration, onboarding, KYC review and approval. Part 6 and Part 7 keep their own collections in the same folder. Every API page in this documentation names the matching Postman request in its `Postman` row. Postman is optional and for manual testing only.

**Port mismatch.** The backend listens on port `3000` by default, but the Postman files ship with `5000`. Either set `PORT=5000` in the backend `.env`, or change the environment values to `http://localhost:3000/api/v1` (`baseUrl`) and `http://localhost:3000` (`serverUrl`). A `connection refused` on the health check almost always means a port mismatch.

**Do not run the whole collection with the Collection Runner (or `newman run` on the whole file).** It is a set of workflows, not a test suite. A blind run stops at every step that needs a code you must supply, creates and changes accounts, changes account status (block, approve, logout from all devices, change password), needs seed data and one signed-in role at a time, and needs files chosen by hand and real provider tokens for social sign-in. Run the folder you are working on, in the order its note gives, signed in as the right role.

## Known Gaps and Cautions

- **Fleet Manager membership management and vehicle assignment APIs do not exist yet.** There is no endpoint to create/suspend a Fleet Manager membership or assign a vehicle to a Driver. Vehicle management and Operator vehicle listing are available (Part 7). Driver-Operator associations, Driver listing and Fleet Manager permission management are available (Part 6). See `Documents/Part-6/` and `Documents/Part-7/`.
- **Driver–Operator association:** create and manage it through the Part 6 API. A newly registered Driver stays ineligible until an Operator invitation is accepted and confirmed (or a Driver-initiated request is approved and accepted). See `Documents/Part-6/04-WORKFLOWS.md`.
- Several response bodies are Prisma records whose full field list is not frozen. They are marked as "Not verified" where the code could not confirm the shape.
- Legacy routes still work, but new code must use the canonical routes. Only some are deprecated and send a `Deprecation` header. See Authentication and Roles.
- Ride ownership answers differ per endpoint (`404` on reading, `403` on cancel, share, SOS). See Ride Management.
- Backend behaviours that a client could easily get wrong are indexed in Known Backend Behaviours.
