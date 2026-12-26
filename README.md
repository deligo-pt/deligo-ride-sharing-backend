# 🚕 Deligo Ride-Sharing Backend

![Node.js](https://img.shields.io/badge/Node.js-18.x-green?style=flat-square&logo=node.js)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict_Mode-blue?style=flat-square&logo=typescript)
![Express.js](https://img.shields.io/badge/Express.js-Framework-lightgray?style=flat-square&logo=express)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-blue?style=flat-square&logo=postgresql)
![Prisma](https://img.shields.io/badge/Prisma-ORM-teal?style=flat-square&logo=prisma)
![Zod](https://img.shields.io/badge/Zod-Validation-darkblue?style=flat-square)

The core backend microservice for the **Deligo Ride-Sharing** platform. Built for high scalability and rapid iteration, this service handles the ride-booking engine, vehicle registration, driver compliance (KYC), and user profiling.

---

## 📑 Table of Contents

- [System Architecture](#-system-architecture)
- [API Contract](#-api-contract)
- [Authentication](#-authentication)
- [Getting Started](#-getting-started)
- [Engineering Standards](#-engineering-standards)

---

## 🏗️ System Architecture

We strictly adhere to a **Domain-Driven, Layered Architecture**. This ensures a clear separation of concerns, making the codebase predictable, testable, and highly scalable.

### Module Structure

Each feature is encapsulated in its own module inside `src/modules/`, one folder per singular domain name. Files follow `<module>.<layer>.ts`:

```text
src/modules/
└── ride/
    ├── ride.route.ts        # Declarative only: authenticate → authorize → validateRequest → controller
    ├── ride.controller.ts   # catchAsync handlers → service call → sendResponse; exports RideController
    ├── ride.service.ts      # HTTP-agnostic business logic + Prisma access; throws AppErrors; exports RideService
    └── ride.validation.ts   # Zod schemas as { body?, query?, params? }; exports RideValidation
```

Every layer exports exactly one grouped object (`<Module>Route` is the default-exported router, `<Module>Controller`, `<Module>Service`, `<Module>Validation`), e.g.:

```ts
router.post(
  '/request',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(RideValidation.requestRide),
  RideController.requestRide,
);
```

All module routers are registered in one place, `src/routes/index.ts`, which `src/app.ts` mounts at `/api/v1`.

---

## 🔌 API Contract

To ensure seamless frontend and mobile integration, all API endpoints must adhere to a strict, predictable JSON response format.

**✅ Success Response (2XX):** built with `sendResponse` (`src/utils/sendResponse.ts`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride accepted successfully",
  "meta": { "page": 1, "limit": 20, "total": 42, "totalPage": 3 },
  "data": { "id": "uuid-1234", "status": "ACCEPTED" }
}
```

`meta` is only present on paginated lists.

**❌ Error Response (4XX / 5XX):** produced only by the global `errorHandler`

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errorSources": [{ "path": "body.licensePlate", "message": "Invalid license plate format." }]
}
```

`errorSources` is always an array (non-field errors get one entry with an empty `path`). Some errors add `meta` with facts the client can act on, such as `{ "attemptsRemaining": 4 }` after a wrong one-time code. `stack` appears only when `NODE_ENV=development`.

Server errors (5xx) are also persisted, redacted and non-blocking, to the `error_logs` table (`ErrorLog` model). Passwords, tokens, OTPs, secrets, `authorization`/`cookie` values and sensitive query-string params are replaced with `[REDACTED]` first (`src/utils/redact.ts`). Which statuses are stored is controlled by `shouldPersistError()` in `src/utils/errorLogger.ts`.

---

## 🔐 Authentication

> 📘 **Building a frontend or mobile app?** Start with the [registration and sign-in guides](<docs/frontend/02-registration-and-approval/README.md>).

Sign-in is handled **by this service** (`src/modules/auth/`). It verifies one-time codes and social provider tokens, checks passwords (hashed with `bcrypt`), and issues its own JWTs. Endpoints and headers are in [shared authentication and errors](<docs/frontend/shared-auth-and-errors.md>).

| Who                   | How they sign in                                                                 |
| :-------------------- | :------------------------------------------------------------------------------- |
| Customer              | Phone or email one-time code, Google, Facebook or Apple (no password)            |
| Driver, TVDE Operator | Email and password; sign-up is confirmed with an email code                      |
| Fleet Manager         | Email and password; the account is created when an Operator appoints the manager |
| Admin, Super Admin    | Invitation by email, then email and password                                     |

Signing in returns a short-lived access token (15 minutes by default) and a refresh token (1 or 30 days). The refresh token is set as an `HttpOnly` cookie; mobile clients also receive it in the response body. Each refresh replaces the refresh token, and reusing an old one revokes all of that user's sessions.

Protected routes need this header:

| Header          | Description                                | Example Value                       |
| :-------------- | :----------------------------------------- | :---------------------------------- |
| `Authorization` | Bearer access token issued by this service | `Bearer eyJhbGciOiJIUzI1NiIsInR...` |

The authentication middleware (`src/middlewares/auth.ts`) verifies the token, checks that it hasn't been revoked, and reads the account's current status from the database on every request.

### Role-Based Access Control (RBAC)

Each user has exactly one of six roles, which routes check with `authorize` or `requireRole`:

- `CUSTOMER`: Can book rides and view their own history.
- `DRIVER`: Can accept rides, update coordinates, and manage KYC documents.
- `TVDE_OPERATOR`: The user behind an Operator (the licensed business). Completes Operator onboarding under `/operator/onboarding/*`.
- `FLEET_MANAGER`: Appointed by an Operator and acting for it (see `OperatorMember`). Has no self-service signup.
- `ADMIN`: Has elevated access to review KYC documents, suspend users, and view global analytics. An optional access label (`SUPPORT`, `REGIONAL`) narrows the scope.
- `SUPER_ADMIN`: Everything an `ADMIN` can do (it satisfies every `ADMIN` route), plus creating other super admins and changing administrators' status.

### Operators, Drivers and Vehicles

These are separate entities with separate lifecycles (`prisma/schema/tvde.prisma`, `manager.prisma`, `assignments.prisma`):

| Entity                      | Notes                                                                                                                                                      |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TvdeOperator`              | The business. Linked one-to-one to its `TVDE_OPERATOR` user. Documents are versioned per type in `TvdeOperatorDocument`.                                   |
| `OperatorMember`            | A Fleet Manager's membership of an Operator (`PENDING`, `ACTIVE`, `SUSPENDED`, `REMOVED`). An Operator has many; a user has one live membership at a time. |
| `Vehicle`                   | Owned by an Operator (an Operator has many). Independent of any driver.                                                                                    |
| `DriverOperatorAssociation` | Driver ↔ Operator: invitation/request, contract, driver consent, operator approval, `ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`, `TERMINATED`, plus full history. One live association per Driver. API: `/operator/associations`, `/drivers/me/associations`, `/associations` (admins); see `docs/backend/modules/Part-6/`. |
| `DriverVehicleAssignment`   | Driver ↔ Vehicle with history. One `ACTIVE` vehicle per driver and one `ACTIVE` driver per vehicle, enforced by the database.                              |

Roles alone are not enough for operator-scoped routes: `requireActiveFleetMember` and `requireApprovedOperator` (`src/middlewares/operator.ts`) also check membership and Operator status.

### Deprecated routes (temporary aliases)

Sprint 1 renamed the old "fleet manager" onboarding to **Operator** onboarding. The old routes still work, forward to the same code, and answer with `Deprecation: true` and a `Link: <new route>; rel="successor-version"` header. Remove them once clients have moved.

| Deprecated route                                                                        | Use instead                      | Differences                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/fleet-manager/signup`                                                       | `POST /auth/operator/signup`     | None. Creates a `TVDE_OPERATOR` (not a `FLEET_MANAGER`).                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /auth/fleet-manager/resend-otp`                                                   | `POST /auth/operator/resend-otp` | None. A signup started on one path can be finished on the other.                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /auth/fleet-manager/verify-otp`                                                   | `POST /auth/operator/verify-otp` | `data.user.role` is now `TVDE_OPERATOR`.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /auth/fleet-manager/login`                                                        | `POST /auth/operator/login`      | Still accepts Operators (flagged deprecated). It is also the login of appointed `FLEET_MANAGER` accounts, which is **not** deprecated.                                                                                                                                                                                                                                                                                                    |
| `/fleet/onboarding/*` (`status`, `business`, `location`, `bank`, `documents`, `submit`) | `/operator/onboarding/*`         | Same auth (`TVDE_OPERATOR`). The old field names and response shape are kept: `businessName`, `legalBusinessName`, `licenseNumber`, `nifNumber`, `businessEmail`, `businessPhone`, `businessLicenseUrl`, `idProofFrontUrl`, `idProofBackUrl`, `addressProofUrl`, `activityDocumentUrl`, `representativeId`, and `profile` with `verificationStatus` (`PENDING_VERIFICATION`, `UNDER_REVIEW`, ...). Validation errors name the new fields. |

The aliases are implemented in `src/modules/operator/operator.legacy.ts` and `src/middlewares/deprecated.ts`, and covered by `pnpm run test:aliases`.

### Driver eligibility (one rule set)

`src/modules/driver/eligibility.service.ts` is the single definition of "may this driver be offered or accept a ride right now?". It returns `{ eligible, qualified, reasons: [{ code, message }] }` with stable reason codes (`VEHICLE_NOT_APPROVED`, `OPERATOR_SUSPENDED`, `DRIVER_DOCUMENT_EXPIRED`, `DRIVER_HAS_ACTIVE_RIDE`, ...), and it is used by: switching online (`PATCH /profile/me`), nearby search, ride request dispatch, scheduled dispatch and ride acceptance. Redis only proposes candidates; the database decides. Registration, account activation, KYC approval, a vehicle record or an assignment are each necessary and none is sufficient.

It checks: user active and a driver; profile not deleted/suspended/blocked; KYC approved; the five KYC documents on file, approved and not expired; a live Driver–Operator association (`ACTIVE`, or `TERMINATION_REQUESTED` while the termination is pending) with an `APPROVED`, not suspended Operator that has an IMT licence number and a valid licence; an `ACTIVE` vehicle assignment (no conflicting assignments); the vehicle `APPROVED`, owned by that Operator, registration/insurance not expired, and matching the ride's vehicle type; and no ride already in progress. The Operator rules (association, Operator status and licence expiry, vehicle ownership) apply in **every** environment, `NODE_ENV=development` included. The only way to skip them is the explicit, test-only `LOCAL_TEST_BYPASS_OPERATOR_RULES=true`, which the app refuses to start with in production (and with an unset `NODE_ENV`, which counts as production); the old `REQUIRE_OPERATOR_FOR_DISPATCH` is ignored. `npm run seed:dev` creates an approved dev Operator and an eligible driver, so the ride flow works locally without the bypass.

**Expiry policy** (`DOCUMENT_EXPIRY_POLICY` in the service). Mandatory: the driving licence date (the product already requires it), a missing date blocks (`DRIVER_DOCUMENT_EXPIRY_MISSING`). Optional, enforced when set: national ID, proof of address, tax ID. Not applicable: selfie. Unresolved, needs Portugal-qualified compliance review: vehicle registration/insurance dates and the Operator licence date (`OPERATOR_LICENCE_EXPIRED` when set and past; a missing date is a _warning_ in the eligibility result and blocks only with `REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH` / `REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH`; `REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH` also requires the vehicle documents themselves). Renewing a date is picked up by the next evaluation.

**Going back online.** A driver is put back online after a ride only if they were online when they took it, did not switch themselves offline during it, and are still eligible. Otherwise they stay offline until they ask to go online, which runs the eligibility check again.

**Scheduled rides.** If the customer still has another open ride when dispatch starts, the ride stays `SCHEDULED` and the next attempt is queued (`SCHEDULED_RIDE_BUSY_RETRY_SECONDS`, at most `SCHEDULED_RIDE_MAX_BUSY_RETRIES`). A ride is never dispatched later than `SCHEDULED_RIDE_DISPATCH_GRACE_MINUTES` after its pickup time: when that window passes or the retries run out it is cancelled (promo code released) and the customer is notified once.

Eligibility only governs _new_ dispatch: revoking it never cancels a ride in progress, and a driver whose eligibility was revoked mid-ride finishes the ride and then stays offline. Changes in standing eligibility are recorded in `driver_eligibility_history` (reason codes only, no document contents; a row is written only when the outcome changes). `GET /drivers/me/eligibility` lets a driver see their own result.

Part 9 adds the centralized eligibility management layer: canonical `NOT_ELIGIBLE` / `ELIGIBILITY_REVIEW` / `ELIGIBLE` / `TEMPORARILY_BLOCKED` status, canonical reason codes, stored latest calculation, complete calculation history, Admin list/detail/history/audit/recheck, Operator and Fleet Manager read access scoped by `DRIVER_VIEW`, Driver self history, and audited `BLOCK`/`EXEMPTION` overrides. A `BLOCK` adds `DRIVER_MANUALLY_BLOCKED`; an `EXEMPTION` can suppress only a narrow documentary allow-list and never identity, KYC, association or assignment blockers. Registration, document, contract, association, Operator, Vehicle, assignment and account-status changes re-evaluate the affected Drivers after commit, and `validateDriverForDispatch` fails closed if eligibility cannot be calculated. See `docs/backend/modules/Part-9/`.

Part 10 integrates that centralized verdict with dispatch: ineligible Drivers are blocked from go-online and excluded from dispatch search, a final fail-closed validation runs immediately before a ride request is sent (skipping, auditing and Redis-cleaning any candidate who is no longer `ELIGIBLE`), Redis availability/location records are removed idempotently on restriction, and dispatch-specific audit actions (`DISPATCH_RESTRICTED`, `REDIS_INVALIDATED`, `PRE_DISPATCH_REJECTED`, `ELIGIBILITY_RESTORED`) are recorded. Restoration never auto-onlines a Driver, and a restriction never cancels an active ride. See `docs/backend/modules/Part-10/` and `npm run test:dispatch-integration`.

Part 13 owns the ride lifecycle: idempotent creation (`POST /rides` + `Idempotency-Key`), the canonical `REQUESTED -> SEARCHING -> DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED` matrix (plus `NO_DRIVER_FOUND`/`EXPIRED`/`CANCELLED`), centralized transitions with optimistic concurrency and immutable `RideStatusHistory`, assignment/reassignment guarded by centralized eligibility and database indexes, Driver arrive/start/complete, payment-decoupled idempotent completion, multi-actor cancellation, Operator/Fleet/Admin role APIs with PII masking, and a transactional ride outbox. See `docs/backend/modules/Part-13/`, `docs/frontend/09-rides-and-dispatch/`, `npm run test:part13` and `npm run test:postman:part13`.

Part 14 owns Ride Matching & Dispatch: Redis GEO discovery and freshness/eligibility/vehicle/category/capacity/service-area filtering, deterministic radius-first ranking, durable DispatchSession/DispatchAttempt/History/Outbox models, time-limited persistent RideOffer lifecycle and reservations, authenticated Driver Socket.IO `driver_offer` delivery (with durable REST fallback), Driver offer/availability APIs, Part 13 atomic assignment integration, authorized reassignment/cancellation sync, durable dispatch-start recovery, maintenance workers, Admin session/attempt/retry/stop APIs (strictly active `SEARCHING` retry only), and reliable outbox event delivery. See `docs/backend/modules/Part-14/`, `docs/backend/workflows/14-part-14-ride-matching-dispatch-workflow.md`, `docs/frontend/09-rides-and-dispatch/14-part-14-matching-and-dispatch.md`, `npm run test:part14` and `npm run test:postman:part14`.

Parts 15 to 22 are documented here:

| Part | Backend | Workflow | Frontend guide |
|:--|:--|:--|:--|
| 15. Real-time location tracking | [Part-15](docs/backend/modules/Part-15/README.md) | [workflow](docs/backend/workflows/15-part-15-real-time-location-tracking-workflow.md) | [guide](docs/frontend/17-real-time-location-tracking/README.md) |
| 16. Fare calculation and pricing | [Part-16](docs/backend/modules/Part-16/README.md) | [workflow](docs/backend/workflows/16-part-16-fare-calculation-pricing-workflow.md) | [guide](docs/frontend/18-fare-calculation-and-pricing/README.md) |
| 17. Payment management | [Part-17](docs/backend/modules/Part-17/README.md) | [workflow](docs/backend/workflows/17-part-17-payment-management-workflow.md) | [guide](docs/frontend/19-payment-management/README.md) |
| 18. Wallet and transactions | [Part-18](docs/backend/modules/Part-18/README.md) | [workflow](docs/backend/workflows/18-part-18-wallet-and-transaction-management-workflow.md) | [guide](docs/frontend/20-wallet-and-transaction-management/README.md) |
| 19. Driver earnings and payouts | [Part-19](docs/backend/modules/Part-19/README.md) | [workflow](docs/backend/workflows/19-part-19-driver-earnings-and-payouts-workflow.md) | [guide](docs/frontend/21-driver-earnings-and-payouts/README.md) |
| 20. Operator revenue and settlement | [Part-20](docs/backend/modules/Part-20/README.md) | [workflow](docs/backend/workflows/20-part-20-operator-revenue-and-settlement-workflow.md) | [guide](docs/frontend/22-operator-revenue-and-settlement/README.md) |
| 21. Cancellation and refunds | [Part-21](docs/backend/modules/Part-21/README.md) | [workflow](docs/backend/workflows/21-part-21-cancellation-and-refund-management-workflow.md) | [guide](docs/frontend/23-cancellation-and-refunds/README.md) |
| 22. Architecture and infrastructure | [Part-22](docs/backend/modules/Part-22/README.md) | [workflow](docs/backend/workflows/22-part-22-system-architecture-and-infrastructure-workflow.md) | [shared reference](docs/frontend/shared-auth-and-errors.md) |

Active rides are limited by the database: partial unique indexes allow one `ACCEPTED`/`DRIVER_ARRIVED`/`IN_PROGRESS`/`EMERGENCY` ride per driver and one open ride (`REQUESTED` plus those) per customer. `SCHEDULED` rides do not count until dispatched. The scheduled-ride worker commits guarded `SCHEDULED -> REQUESTED -> SEARCHING` transitions before handing off to durable Part 14 dispatch, so a duplicate or retried job cannot reset a ride that has moved on.

See `npm run test:driver-eligibility` and `npm run test:vehicle-eligibility` (strict by default; run either with `LOCAL_TEST_BYPASS_OPERATOR_RULES=true` for the lenient variant), `npm run test:eligibility-config` and, for the Part 9 management layer, `npm run test:driver-eligibility-management` / `npm run test:postman:part9`.

---

## 🚀 Getting Started

### 1. Prerequisites

Ensure you have the following installed on your machine:

- **Node.js** (v18.x or higher)
- **PostgreSQL** (v14.x or higher)
- **RustFS** (S3-compatible object storage for KYC documents & vehicle photos; `docker compose up` starts one locally)

### 2. Environment Configuration

Clone the repository and set up your local environment variables:

```bash
cp .env.example .env
```

Be sure to populate the `.env` file with your local `DATABASE_URL` and external storage API credentials.

### 3. Installation & Database Sync

Install dependencies and align your local database with the Prisma schema:

```bash
# Install Node modules
npm install

# Apply committed migrations to PostgreSQL (use `npx prisma migrate dev` to create a new one)
npx prisma migrate deploy

# Generate the Prisma Client types
npx prisma generate
```

_(Optional)_ Seed your local database with development data: pricing rules, Lisbon surcharge zones, the `WELCOME20` promo code and test accounts (the script prints their logins):

```bash
pnpm run seed:dev
```

The seed only creates missing records. It never deletes or updates existing ones, so it is safe to re-run. It refuses to run when `NODE_ENV=production`. If `DATABASE_URL` points anywhere other than `localhost` or `127.0.0.1` (for example a shared Supabase database), it also refuses unless you opt in for that one run:

```bash
ALLOW_HOSTED_DB_SEED=true pnpm run seed:dev
```

Customers sign in with a one-time code. When `NODE_ENV` is explicitly `development`, the code for any `*@deligo.test` email or `+35191000000X` phone is `123456`, it is printed in the server console, and no email or SMS is sent to those contacts. Never run an internet-reachable server with `NODE_ENV=development`: anyone could sign in to those customer accounts.

`pnpm run test:ride` runs the ride billing end-to-end test, `pnpm run test:part13` runs the Part 13 ride-management suite (creation/idempotency, lifecycle, assignment, arrival/start/completion, cancellation, RBAC and outbox), and `pnpm run test:auth-security` runs the authentication security regression tests. All need a local database and Redis that have been migrated and seeded. `pnpm run test:postman:part13` runs the Part 13 Postman folder.

`docker compose` runs with `NODE_ENV=production` unless your `.env` sets `NODE_ENV=development`. Production (also what an unset `NODE_ENV` means) additionally requires `SMTP_USER`, `SMTP_PASS`, both `BULKGATE_*` values and a non-localhost `ADMIN_FRONTEND_URL`.

`docker compose` does not start until `JWT_SECRET`, `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are set in your `.env` or shell. Generate a different value for each with `openssl rand -base64 48`.

PostgreSQL, Redis and the RustFS console answer on this machine only; set `INFRA_BIND_ADDRESS` to change that. The profiles `proxy`, `monitoring` and `backup` add the reverse proxy, Prometheus and database backups, for example `docker compose --profile monitoring up -d`. See [Containers & Delivery](docs/backend/modules/Part-22/07-CONTAINERS-AND-DELIVERY.md).

> ⚠️ The seeded passwords are public in this repository and include a Super Admin. Do not set `ALLOW_HOSTED_DB_SEED` in `.env`, and never seed a database that is reachable by real users.

### 4. Bootstrapping the Server

Start the application in development mode with hot-reloading enabled:

```bash
npm run dev
```

To visualize and directly interact with your local database, launch Prisma Studio:

```bash
npx prisma studio
```

---

## 📝 Engineering Standards

When contributing to this repository, please adhere to the following guidelines:

- **Strict Type Safety:** The use of `any` is strictly prohibited. Define explicit TypeScript interfaces or infer them dynamically using Prisma and Zod.
- **Graceful Error Handling:** Controllers wrap handlers in `catchAsync` (no `try/catch`); services throw `AppError` subclasses (`BadRequestError`, `NotFoundError`, `ForbiddenError`, `ConflictError`, …). The global error handler formats every failure.
- **Database Migrations:** Any modification to the Prisma schema (`prisma/schema/*.prisma`) must ship with a migration (`npx prisma migrate dev`), followed by `npx prisma generate`. Never use `prisma db push --accept-data-loss` against shared or production databases to ensure type definitions remain synchronized.
- **Service Isolation:** Controllers should never interact with the database directly. All Prisma logic must be abstracted into the respective Domain Service, which must stay HTTP-agnostic (no `Request`/`Response`).
- **Validation:** Zod schemas live in `<module>.validation.ts` and run through `validateRequest(...)` in the route; controllers never call `.parse()`.
