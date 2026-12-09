# Manual Postman Testing Guide

Import the two files at the repository root:

- `DeliGo Ride-Sharing API.postman_collection.json`
- `DeliGo-TVDE-Local.postman_environment.json`

Then select the **DeliGo TVDE Local** environment in Postman. Everything below is local
development only; the credentials are the development seed, never production secrets.

---

## 1. Start the backend and seed the database

```powershell
npm install
npx prisma generate
npx prisma migrate deploy
npm run seed:dev
npm run dev
```

`baseUrl` must point at the port the backend really listens on. The environment ships with
`http://localhost:5000/api/v1`; the project `.env` uses `PORT=5000`, so they match. `serverUrl`
is the same origin without `/api/v1` and is used only by the health check.

Check the server before Postman:

```powershell
curl http://localhost:5000/health
```

---

## 2. Local seed accounts

| Role | E-mail | Password | Notes |
|---|---|---|---|
| SUPER_ADMIN | `superadmin@deligo.test` | `SuperAdmin@123` | Global admin |
| ADMIN | `admin@deligo.test` | `Admin@123` | Regular admin, for ADMIN vs SUPER_ADMIN checks |
| TVDE_OPERATOR (owner) | `operator.approved@deligo.test` | `Operator@123` | Approved operator, owns the dev fleet |
| TVDE_OPERATOR (pending) | `fleet.pending@deligo.test` | `Fleet@123` | Under review, not an approved operator |
| FLEET_MANAGER (full) | `fleet.manager@deligo.test` | `Fleet@123` | All association + vehicle permissions |
| FLEET_MANAGER (read-only) | `fleet.limited@deligo.test` | `Fleet@123` | `DRIVER_VIEW` + `VEHICLE_VIEW` only |
| DRIVER (eligible, associated) | `driver.ready@deligo.test` | `Driver@123` | Approved KYC, active association and vehicle |
| DRIVER (approved, unassociated) | `driver.free@deligo.test` | `Driver@123` | Use for Part 6 invitation → activation |
| DRIVER (pending) | `driver.pending@deligo.test` | `Driver@123` | KYC under review; safe for registration Save |
| CUSTOMER | `customer@deligo.test` | code `123456` | Customers have no password |

All `@deligo.test` addresses use the fixed local code `123456` for code-based sign-in.

---

## 3. Sign in once per role

Open **01a - Role Logins (Part 6 & 7)** and run the login you need:

| Login request | Saves |
|---|---|
| Login - SUPER_ADMIN | `superAdminToken`, `accessToken` |
| Login - ADMIN | `adminToken`, `accessToken` |
| Login - OPERATOR owner | `ownerToken`, `operatorToken`, `accessToken` |
| Login - FLEET_MANAGER (full permissions) | `fmToken`, `fleetManagerToken`, `accessToken` |
| Login - FLEET_MANAGER (read-only) | `fmLimitedToken`, `fleetLimitedToken`, `accessToken` |
| Login - DRIVER | `driverToken`, `accessToken` |
| Login - DRIVER (unassociated) | `driverFreeToken`, `accessToken` |

- Part 7 requests use their own role token (`ownerToken`, `fmToken`, `adminToken`, `driverToken`),
  so you can run the folder without switching the environment by hand.
- Part 6 requests use `accessToken`. **Run the login for the role you are about to test first**,
  then open the matching Part 6 subfolder.
- The refresh token is an HttpOnly cookie (`rt_<portal>`) kept in Postman's cookie jar; do not
  copy it.

---

## 4. Part 6 — Driver–Operator Association

Folder: **09 - Part 6 Driver–Operator Association**.

### Operator invites, Driver accepts, Operator confirms

1. **Login - OPERATOR owner** (or FLEET_MANAGER full).
2. Operator / Fleet Manager → **Invite a Driver**. The request body uses `driver.free@deligo.test`
   by default; the response saves `associationId`.
3. **Login - DRIVER (unassociated)**.
4. Driver → **Accept an invitation** (uses `associationId`).
5. **Login - OPERATOR owner** again.
6. Operator / Fleet Manager → **Confirm association**. The association becomes `ACTIVE`; the
   Operator licence check runs here.
7. Driver → **List my associations** / **Get my association** to verify the contract and history.

### Suspension, reinstatement and termination

- Operator/Fleet Manager: **Suspend association**, **Reinstate association**, **Request termination**.
- Driver: **Request termination**, **Confirm termination**, **Decline termination**.
- Admin oversight: **Force-suspend association**, **Force-terminate association**.

### Fleet Manager permissions

- **List Fleet Manager members** saves the first membership id to `fleetManagerMemberId`.
- **Update Fleet Manager permissions** replaces the permission array. Valid values are the
  `FleetManagerPermission` enum (association + vehicle permissions). Run it as the **operator
  owner**; a Fleet Manager cannot change permissions.
- Use **fleet.limited@deligo.test** to prove a read-only Fleet Manager is refused (403) on
  invite/suspend/terminate.

### Driver eligibility

- Driver → **List approved Operators** / **Request an association (flag on)** (driver-initiated
  requests need `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`).
- After activation, `GET /drivers/me/eligibility` should report the association/operator reasons.
  A missing operator licence, an expired licence or a suspended operator blocks eligibility.

> The full deterministic Part 6 lifecycle (four temporary Drivers, contracts, suspension,
> termination, admin actions) is automated by `npm run test:postman:association`. Use it when you
> want a repeatable run rather than clicking through Postman.

---

## 5. Part 7 — Vehicle Management

Folder: **10 - Part 7 Vehicle Management**. Run the subfolders in order.

1. **01 - Vehicles and Documents** — login as **Login - OPERATOR owner** (or Fleet Manager full),
   then:
   - **Create vehicle** saves `vehicleId`; plate/vin come from the environment
     (`vehiclePlate` / `vehicleVin`). Change the plate before a second run, or reset the DB.
   - **Add registration document**, **Add insurance document**, **Add inspection document** save
     `registrationDocId`, `insuranceDocId`, `inspectionDocId`.
   - **Submit vehicle for review**.
   - **Limited Fleet Manager cannot create a vehicle** must return `403` (uses `fmLimitedToken`).
2. **02 - Review and Approval** — login as **Login - ADMIN**:
   - Start review, reject without reason (422), reject with reason, replace insurance,
     approval before verification (400), verify all documents, approve the vehicle.
   - Every step saves the ids it needs.
3. **03 - Lifecycle** — suspend as Fleet Manager, reinstate/deactivate/reactivate as Admin,
   reject/resubmit/approve.
4. **04 - Driver Read-only and History** — login as **Login - DRIVER**; the Driver can only read
   their own vehicle, and the final Admin detail shows the full history.

> `npm run test:postman:vehicle` runs the same workflow automatically with a unique plate and
> cleans up after itself.

---

## 6. Driver Registration and private documents

Folder: **03 - Driver Panel / Driver Registration (self-registration)**.

- Use **Login - DRIVER (unassociated)** or `driver.pending@deligo.test`; `driver.ready` has an
  approved KYC, so its identity fields are locked (`409 IDENTITY_LOCKED_AFTER_KYC_APPROVAL`).
- **Get my registration** — no registration yet is a valid `200` with `registration: null`.
- **Save my registration** — saves `driverRegistrationId`. Set `uploadedFileUrl` to a URL under
  the public bucket's `avatars/` folder (for example
  `http://localhost:9001/deligo-ride-sharing/avatars/sample.png`) or upload one first.
- **Submit my registration** and **Cancel my registration** are separate workflows: submit from a
  complete DRAFT, cancel from a DRAFT/CANCELLED registration.

Private document endpoints need `RUSTFS_PRIVATE_BUCKET` (see `.env.example`). The upload request
uses a file chosen in Postman; the collection cannot ship a binary. The dev integration Newman
report covers GET/PUT registration, and `npm run test:driver-registration` /
`npm run test:driver-registration-e2e` cover the full lifecycle against a throwaway database.

Admin side: **06 - Admin Panel / Driver Registration review** (list, get, complete) and
**Driver Documents review** (pending, versions, review, reconcile).

---

## 7. Role-based access checks

- **03 - Driver Panel** endpoints must return `401` without a token and `403` for another role.
- **05 - Fleet Manager Panel** contains the two expected-403 boundary requests.
- **06 - Admin Panel / Permission boundaries (run as ADMIN)** proves an ADMIN cannot invite a
  SUPER_ADMIN or change another administrator's status.
- **07 - Super Admin Panel** proves SUPER_ADMIN can.
- Part 7's **Limited Fleet Manager cannot create a vehicle** expects `403`.

---

## 8. Environment variables you may need to change

| Variable | Default | Why |
|---|---|---|
| `baseUrl` | `http://localhost:5000/api/v1` | Must match backend `PORT` |
| `serverUrl` | `http://localhost:5000` | Health check only |
| `adminEmail` | `admin@deligo.test` | Regular ADMIN |
| `vehiclePlate`, `vehicleVin` | `P7-MANUAL-0001`, `1HGCM82633A000001` | Unique per vehicle; change before a rerun or after resetting the DB |
| `vehicleRegistrationUrl`, `vehicleInsuranceUrl`, `vehicleInsuranceV2Url`, `vehicleInspectionUrl` | RustFS URLs | Stored as document URLs; no real file is downloaded |
| `associationContractUrl` | RustFS sample contract | Stored as the contract document URL |
| `uploadedFileUrl` | empty | Set to a public `avatars/` URL before Save registration |

Tokens and ids are filled automatically by request test scripts. If a request says a variable is
missing, run its setup request first.

---

## 9. Common problems

| Symptom | Cause / fix |
|---|---|
| `ECONNREFUSED` on health check | Backend not running, or `baseUrl`/`serverUrl` port differs from `PORT` |
| `401` on a Part 6 request | Run the role login from **01a** first; `accessToken` belongs to the last login |
| `403` on a Part 7 request | Use the matching login; read-only Fleet Manager tokens are intended to fail write requests |
| `409` "identity locked" on Save registration | You are using `driver.ready` (KYC approved). Use `driver.free` or `driver.pending` |
| `409` duplicate licence plate | Change `vehiclePlate` (and `vehicleVin`) before creating another vehicle |
| `429` on login | Auth limiter is 20 attempts / 15 min per IP. Wait or restart Redis locally; do not loop logins |
| Private upload returns `503` | `RUSTFS_PRIVATE_BUCKET` is not set; configure it and restart the server |
| Newman root run creates data | It creates a vehicle and documents; delete them or use the automated Part 7 runner which cleans up |

Never run the whole collection top-to-bottom: it contains expected failures, OTP steps and
state-changing workflows. Run the folder you are testing, in order.
