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

> 📘 **Building the customer app (Web or Mobile)?** Read [Customer Authentication, Profile & Contact Verification](docs/customer-auth.md).

Sign-in is handled **by this service** (`src/modules/auth/`). It verifies one-time codes and social provider tokens, checks passwords (hashed with `bcrypt`), and issues its own JWTs. The endpoint reference, including driver, fleet manager and admin sign-in, is in [docs/Auth.md](docs/Auth.md) (written in Bengali).

| Who | How they sign in |
| :--- | :--- |
| Customer | Phone or email one-time code, Google, Facebook or Apple (no password) |
| Driver, Fleet Manager | Email and password; sign-up is confirmed with an email code |
| Admin | Invitation by email, then email and password |

Signing in returns a short-lived access token (15 minutes by default) and a refresh token (1 or 30 days). The refresh token is set as an `HttpOnly` cookie; mobile clients also receive it in the response body. Each refresh replaces the refresh token, and reusing an old one revokes all of that user's sessions.

Protected routes need this header:

| Header | Description | Example Value |
| :--- | :--- | :--- |
| `Authorization` | Bearer access token issued by this service | `Bearer eyJhbGciOiJIUzI1NiIsInR...` |

The authentication middleware (`src/middlewares/auth.ts`) verifies the token, checks that it hasn't been revoked, and reads the account's current status from the database on every request.

### Role-Based Access Control (RBAC)
Each user has one role, which routes check with `authorize` or `requireRole`:
- `CUSTOMER`: Can book rides and view their own history.
- `DRIVER`: Can accept rides, update coordinates, and manage KYC documents.
- `FLEET_MANAGER`: Manages a fleet.
- `ADMIN`: Has elevated access to review KYC documents, suspend users, and view global analytics. `SUPER_ADMIN` is not a separate role but an access level on an admin account.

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

*(Optional)* Seed your local database with development data: pricing rules, Lisbon surcharge zones, the `WELCOME20` promo code and test accounts (the script prints their logins):
```bash
pnpm run seed:dev
```

The seed only creates missing records. It never deletes or updates existing ones, so it is safe to re-run. It refuses to run when `NODE_ENV=production`. If `DATABASE_URL` points anywhere other than `localhost` or `127.0.0.1` (for example a shared Supabase database), it also refuses unless you opt in for that one run:
```bash
ALLOW_HOSTED_DB_SEED=true pnpm run seed:dev
```
Customers sign in with a one-time code. When `NODE_ENV` is explicitly `development`, the code for any `*@deligo.test` email or `+35191000000X` phone is `123456`, it is printed in the server console, and no email or SMS is sent to those contacts. Never run an internet-reachable server with `NODE_ENV=development`: anyone could sign in to those customer accounts.

`pnpm run test:ride` runs the ride billing end-to-end test, and `pnpm run test:auth-security` runs the authentication security regression tests. Both need a local database and Redis that have been migrated and seeded.

`docker compose` runs with `NODE_ENV=production` unless your `.env` sets `NODE_ENV=development`. Production (also what an unset `NODE_ENV` means) additionally requires `SMTP_USER`, `SMTP_PASS`, both `BULKGATE_*` values and a non-localhost `ADMIN_FRONTEND_URL`.

`docker compose` does not start until `JWT_SECRET`, `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are set in your `.env` or shell. Generate a different value for each with `openssl rand -base64 48`.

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