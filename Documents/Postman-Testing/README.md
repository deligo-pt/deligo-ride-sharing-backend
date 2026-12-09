# Manual Postman Testing Guide

Import the two files from the `postman/` folder:

- `DeliGo Ride-Sharing API.postman_collection.json` (collection name: **Registration & Approval**)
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

## 3. Which collection to open

The files are deliberately separated:

| Collection | Folders | Use |
|---|---|---|
| **Registration & Approval** (`DeliGo Ride-Sharing API.postman_collection.json`) | Admin review, Customer auth/profile, Driver registration, Operator onboarding, Shared reference | Registration, onboarding, KYC review and approval |
| **Part 6** (`Part-6-Driver-Operator-Association.postman_collection.json`) | 00–10 workflow folders | Driver–Operator association |
| **Part 7** (`Part-7-Vehicle-Management.postman_collection.json`) | 00–04 workflow folders | Vehicle management |

The Registration & Approval collection has no Part 6 or Part 7 requests. Use the matching
standalone collection for those features.

### Registration & Approval: run order

Run the five folders in this order:

1. **Customer Authentication, Profile & Contact Verification**
2. **Driver App: Registration, from Sign-up to Approval**
3. **TVDE Operator Panel: Sign-up and Onboarding**
4. **Admin and Super Admin Panel: Reviewing Registrations**
5. **Shared Reference: Headers, Tokens, Responses and Errors**

Each folder has its own login/sign-up request and its own role token. No manual switching is
needed. The driver and operator sign-up requests generate a fresh e-mail, NIF and IMT licence on
every execution.

---

## 4. Part 6 — Driver–Operator Association

Open the standalone **Part 6** collection and `Part-6-Local.postman_environment.json`.

### Operator invites, Driver accepts, Operator confirms

1. Run **00 - Setup & Logins** → **Login - OPERATOR owner** (or FLEET_MANAGER full).
2. Operator / Fleet Manager → **Invite a Driver**. The response saves `associationId`.
3. Run **Login - DRIVER A**.
4. Driver → **Accept an invitation** (uses `associationId`).
5. Run **Login - OPERATOR owner** again.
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

Open the standalone **Part 7** collection and `Part-7-Local.postman_environment.json`.
Run the subfolders in order.

1. **00 - Setup & Logins** — Operator, full/limited Fleet Managers, Admin and Driver tokens.
2. **01 - Vehicles and Documents** — create the vehicle (`vehicleId`), upload documents
   (`registrationDocId`, `insuranceDocId`, `inspectionDocId`) and submit it for review.
3. **02 - Review and Approval** — reject without a reason (422), reject with a reason, replace
   insurance, verify all documents, approve the vehicle.
4. **03 - Lifecycle** — suspend, reinstate, deactivate, reactivate, reject, resubmit and approve.
5. **04 - Driver Read-only and History** — the Driver can only read their own vehicle, and the
   final Admin detail shows the full history.

> `npm run test:postman:vehicle` runs the same workflow automatically with a unique plate and
> cleans up after itself.

---

## 6. Registration & Approval collection

The five folders:

| Folder | What it covers |
|---|---|
| **Admin and Super Admin Panel: Reviewing Registrations** | Admin/Super Admin login and refresh, invitations, users, Driver registrations, private document review, KYC decisions, Operator approval and IMT licence expiry |
| **Customer Authentication, Profile & Contact Verification** | Seeded customer OTP sign-in, refresh, profile get/update, e-mail contact request/verify, brand-new customer creation |
| **Driver App: Registration, from Sign-up to Approval** | Sign-up, verify, registration draft, five private documents, submit, eligibility |
| **TVDE Operator Panel: Sign-up and Onboarding** | Sign-up, verify, business/location/bank/documents, submit, licence dates |
| **Shared Reference: Headers, Tokens, Responses and Errors** | Header rules, token use, response envelopes, error codes, local accounts and fixtures |

Every login, sign-up verification, OTP verification, token refresh and token-returning response
saves tokens and ids to the environment automatically. The collection-level test script also
chains any token or id returned by a request.

Driver document uploads use the fixtures `postman/fixtures/sample-id.png` (private documents) and
`postman/fixtures/sample-avatar.png` (avatar). If Postman cannot resolve the relative path, select
the same file manually in the request body.

Admin-side review requests use `{{adminToken}}`. They find the Driver registration by
`{{newDriverEmail}}`, approve the five pending private documents, complete the registration and
approve KYC. Run the Driver and Operator folders before the Admin folder.

---

## 7. Role-based access checks

- Protected Registration & Approval endpoints return `401` without a token and `403` for the wrong
  role.
- The Admin folder's last request proves an `ADMIN` cannot invite a `SUPER_ADMIN` (`403`).
- Part 6's limited Fleet Manager requests prove read-only permissions (`403`).
- Part 7's **Limited Fleet Manager cannot create a vehicle** expects `403`.

---

## 8. Environment variables you may need to change

Registration & Approval environment:

| Variable | Default | Why |
|---|---|---|
| `baseUrl` | `http://localhost:5000/api/v1` | Must match backend `PORT` |
| `serverUrl` | `http://localhost:5000` | Health check only |
| `otp` | `123456` | Fixed code for every `@deligo.test` contact in development |
| `superAdminEmail`, `adminEmail`, `driverEmail`, `operatorEmail` | Seeded accounts | Sign-in |
| `newDriverEmail`, `newOperatorEmail`, `newCustomerEmail` | empty | Generated by the collection; leave empty |
| `contactPhone` | `+351910000003` | Test phone for contact verification; change it if the local number is already used |
| `driverAvatarUrl`, `operatorDocumentUrl` | empty | Saved by the upload requests |
| `baseUrl`/`serverUrl` port | `5000` | Change if your backend uses another port |

Part 6 and Part 7 have their own environments with their own vehicle/contract defaults.

Tokens and ids are filled automatically by request test scripts. If a request says a variable is
missing, run its setup request first.

---

## 9. Common problems

| Symptom | Cause / fix |
|---|---|
| `ECONNREFUSED` on health check | Backend not running, or `baseUrl`/`serverUrl` port differs from `PORT` |
| `401` on a Part 6 request | Run **00 - Setup & Logins** for the right role first |
| `403` on a Part 7 request | Use the matching login; read-only Fleet Manager tokens are intended to fail write requests |
| `409` "identity locked" on Save registration | You are using an approved Driver. The fresh sign-up Driver created by the collection is the intended account |
| `409` duplicate licence plate | Change `vehiclePlate` (and `vehicleVin`) in the Part 7 environment before a second run |
| `429` on login or OTP | Auth limiter / OTP cooldown. Wait; do not loop requests |
| Private upload returns `503` | `RUSTFS_PRIVATE_BUCKET` is not set; configure it and restart the server |
| Admin folder says no submitted registration | Run the Driver folder first |
| Fewer than five documents approved | Run the five **Approve pending Driver document** requests after the Driver submits |

Never run a whole collection blindly if it contains expected failures, OTP steps and state-changing
workflows. Run the folder you are testing, in order.
