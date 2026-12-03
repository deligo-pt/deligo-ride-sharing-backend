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

Backend-side references: [../Auth.md](../Auth.md) (authentication architecture, in Bengali) and [../POSTMAN-AUTH-TESTING.md](../POSTMAN-AUTH-TESTING.md) (testing guide). If a frontend document and `Auth.md` ever disagree on a request/response shape, the source code wins - tell the backend team.

## Test it in Postman first

Import `DeliGo Ride-Sharing API.postman_collection.json` and `DeliGo-TVDE-Local.postman_environment.json` from the repository root, select the environment, run **00 - Getting Started**, then sign in (folder **01 - Shared Authentication**). Each panel has its own folder with the requests in execution order. The reference tables in these documents list the matching Postman request for every endpoint.

## The basics

| Topic | Rule |
|---|---|
| Base URL | `<server>/api/v1` (local: `http://localhost:5000/api/v1`). The health check is **outside** it: `GET <server>/health`. |
| Format | JSON in and out. Auth endpoints accept **only** `Content-Type: application/json` (anything else is `415`). File uploads use `multipart/form-data`. |
| Authentication | `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes (`expiresIn: 900`). See [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md). |
| Refresh token | An HttpOnly cookie (`rt_<portal>`); never readable from JavaScript. Send requests to `/auth/*` with credentials (`fetch(..., { credentials: 'include' })`, axios `withCredentials: true`). |
| IDs | UUID strings. |
| Dates | ISO 8601 strings (UTC). |
| Success envelope | `{ "success": true, "statusCode": 200, "message": "...", "data": ..., "meta": ... }` (`meta` only on some lists). |
| Error envelope | `{ "success": false, "statusCode": 4xx, "message": "...", "code": "...", "errorSources": [{ "path": "...", "message": "..." }] }` |
| Language | Error and success `message` texts are English and meant for developers: translate by `code` / status in the UI. |
| CORS | Browser origins must be in the backend allow-list (`CORS_ORIGIN`, comma separated; outside production it defaults to `http://localhost:3000` and `http://localhost:5173`). Allowed request headers: `Content-Type`, `Authorization`, `X-Client-Platform`, `X-Platform`, `X-Auth-Portal`. |
| Rate limiting | Per IP on the whole API (120 requests/minute) and stricter on auth, uploads and ride requests. `429` carries `Retry-After`. |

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
- Deprecated aliases (`/auth/driver/login`, `/fleet/onboarding/*`, ...) still work but new code must use the canonical routes. They are listed in [SHARED-AUTHENTICATION.md](SHARED-AUTHENTICATION.md#legacy-and-deprecated-routes).
- Malformed JSON request bodies currently produce a `500 INTERNAL_SERVER_ERROR` instead of a `400`; always send valid JSON.
