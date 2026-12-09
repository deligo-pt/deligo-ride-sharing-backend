# Part 6 — Postman Collection

Part 6 lives inside the unified Postman collection:

- `postman/DeliGo Ride-Sharing API.postman_collection.json` — collection name **DeliGo Ride-Sharing API**
- `postman/DeliGo-TVDE-Local.postman_environment.json` — environment name **DeliGo-TVDE-Local**

The Part 6 workflow is in the top-level folders **`Part 6 - 00 - Setup & Logins`** through
**`Part 6 - 10 - Final consistency checks`**. The licence-renewal request is
`PATCH /operator/licence`.

The first five folders of the same collection are the Registration & Approval workflow. There are
no separate Part 6 collection or environment files.

---

## 1. What was added

| Folder | Requests |
|---|---|
| Part 6 - 00 | 9: setup logins and owner onboarding status |
| Part 6 - 01 to 10 | 62: invitations, consent, contracts, Fleet Manager permissions, suspension, termination, licence renewal and final checks |
| Operator licence | `PATCH /operator/licence` inside Part 6 - 09 |

Every request includes:

- a description with the authorised role and the status it expects;
- a test script that fails on the wrong status or response shape;
- automatic variable capture where useful (`associationId`, `driverProfileId`,
  `operatorId`, `fleetManagerMemberId`).

The collection is a set of workflows, not a top-to-bottom suite. Run one role's folder at a time,
signed in as that role.

---

## 1a. Executable folders

The unified collection contains **71 Part 6 requests in 11 prefixed folders** and was designed to
be run in order. It logs in as the owner, the full-permission Fleet Manager, a `DRIVER_VIEW`-only
Fleet Manager, four Drivers and the Admin; switches tokens per request; and walks every association
status.

Run it with the repository runner:

```powershell
$env:ALLOW_HOSTED_DB_TEST='true'; npm run test:postman:association
```

The runner:

1. checks the seed accounts and the approved Operator;
2. creates four temporary Drivers and one limited Fleet Manager;
3. starts the API in-process with the test-only Redis stand-in;
4. runs the `Part 6 - ...` folders of the unified collection with **Newman**;
5. removes the test data and restores the Operator licence dates.

Latest result:

```text
requests    71   failed 0
assertions 236   failed 0
Part 6 Postman collection passed.
```

For manual use, run `npm run seed:dev` (it creates `driver.a` … `driver.d`), import the unified
collection and `DeliGo-TVDE-Local.postman_environment.json`, set
`ALLOW_DRIVER_INITIATED_ASSOCIATION=true` on the server, adjust `baseUrl`, then execute the
`Part 6 - ...` folders in order. The runner is the easier and repeatable way.

## 2. Environment variables

| Variable | Default | Used for |
|---|---|---|
| `baseUrl` | `http://localhost:5000/api/v1` | All requests |
| `ownerToken`, `fmToken`, `fmLimitedToken` | empty | Set by the setup logins |
| `driverAToken` … `driverDToken` | empty | Set by the setup logins |
| `associationAId` … `associationDId` | empty | Path ids captured by the workflow |
| `part6OperatorId` | empty | Driver-initiated request; captured by the available-Operators list |
| `driverAProfileId` … `driverDProfileId` | empty | Invitations; captured by `GET /operator/drivers` |
| `fleetManagerMemberId` | empty | Permission update; captured by `GET /operator/members` |
| `associationContractUrl` | local sample contract URL | Must be replaced with a real uploaded URL |
| `associationContractReference` | `CT-2026-001` | Contract reference |
| `associationLicenceExpiresAt` | `2035-12-31T00:00:00.000Z` | Licence renewal |

> The seeded IMT licence certificate and contract example URLs are placeholders. Upload a file
> with `POST /upload` (`folder=association-contracts`) and put the returned URL in
> `associationContractUrl` before inviting a Driver with a contract.

**Port:** the collection defaults to `5000`; the backend defaults to `3000`. Either set
`PORT=5000` in `.env` or change `baseUrl`/`serverUrl` to the port the server really uses.

---

## 3. Setup

1. Start the backend and ensure the Part 6 migrations are applied.
2. Run `npm run seed:dev` on the local database. The seed creates the normal dev accounts:
   - `operator.approved@deligo.test` / `Operator@123`
   - `fleet.manager@deligo.test` / `Fleet@123` (ACTIVE membership, all permissions)
   - `driver.ready@deligo.test` / `Driver@123` (already associated)
   - `driver.pending@deligo.test` / `Driver@123`
3. The current local database also has the dedicated Part 6 Postman accounts below. If you reset the
   database, either re-create them (the runner does this automatically) or use the temporary
   accounts created by `npm run test:postman:association`.
4. Import the unified collection and `DeliGo-TVDE-Local.postman_environment.json`, select the
   environment, and run **Part 6 - 00 - Setup & Logins** first. Tokens are saved automatically.

### Local Part 6 Postman accounts

| Role | E-mail | Password | Notes |
|---|---|---|---|
| Operator owner | `operator.approved@deligo.test` | `Operator@123` | Approved dev Operator |
| Fleet Manager (full) | `fleet.manager@deligo.test` | `Fleet@123` | All association permissions |
| Fleet Manager (limited) | `fleet.limited@deligo.test` | `Fleet@123` | `DRIVER_VIEW` only |
| Driver A | `driver.a@deligo.test` | `Driver@123` | No association |
| Driver B | `driver.b@deligo.test` | `Driver@123` | No association |
| Driver C | `driver.c@deligo.test` | `Driver@123` | No association |
| Driver D | `driver.d@deligo.test` | `Driver@123` | No association |
| Super Admin | `superadmin@deligo.test` | `SuperAdmin@123` | Admin oversight |

These are local test accounts only. The runner `npm run test:postman:association` still uses its own
throw-away accounts and removes them afterwards.

---

## 4. Suggested run order

### A. Operator owner or Fleet Manager

1. Sign in with `portal=operator`.
2. **09 → Operator / Fleet Manager → List Drivers**. Confirm a Driver id is captured.
3. Upload a contract with `POST /upload` (`folder=association-contracts`) and set
   `associationContractUrl`.
4. **Invite a Driver**.
5. Sign in as the Driver (another Postman window or change credentials) and **Accept an
   invitation** with `consent: true`.
6. Sign back in as the Operator/Fleet Manager and **Confirm association**.
7. Exercise **Suspend**, **Reinstate**, **Update the contract**, termination requests, etc.

### B. Driver

1. Sign in with `portal=driver`.
2. **List my associations** → **Get my association**.
3. Accept/reject or start/confirm/decline termination as appropriate.
4. **List approved Operators** and **Request an association** only when
   `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`.

### C. Owner-only permissions

1. Sign in as the Operator owner.
2. **List Fleet Manager members** captures `fleetManagerMemberId`.
3. **Update Fleet Manager permissions** replaces the permission set with the array in the request.

### D. Admin oversight

1. Sign in as `SUPER_ADMIN` (or an invited `ADMIN`).
2. **List associations** captures an `associationId`.
3. **Get association**, **Force-suspend**, **Force-terminate**.
   Admins cannot confirm/approve an association.

### E. Licence renewal

1. Sign in as `TVDE_OPERATOR`.
2. **04 → Operator Onboarding → Licence dates (renewal)**.
3. Use a future date. Activation of new associations works again on the next request.

---

## 5. Built-in tests

Each Part 6 request asserts:

- the expected HTTP status;
- the standard envelope (`success`, `statusCode`, `message`);
- the expected `data` object/array;
- the expected association status where relevant;
- id capture for the next step.

A list test only asserts the array shape and captures the first item when present; an empty list is
not treated as a failure.

---

## 6. Verification

A repository script validates the collection structure, endpoint coverage and variables:

```powershell
npm run postman:verify
```

Expected output:

```text
Postman collections verified: Part 6 section 71 executable requests / 11 folders; 28 endpoints; all variables defined.
```

The verifier checks:

- the collection and environment are valid JSON;
- the `Part 6 - ...` folders exist;
- every expected method + path exists;
- every request has a description and a test script;
- every `{{variable}}` exists in the unified environment;
- the licence-renewal request calls `PATCH /operator/licence`.

The same behaviours are covered automatically by `npm run test:association` (API-level) and
`npm run test:postman:association` (the Part 6 folders of the unified collection through Newman). See
[07 — Testing](./07-TESTING.md).

---

## 7. Related documentation

- [03 — API Endpoints](./03-API-ENDPOINTS.md)
- [04 — Workflows](./04-WORKFLOWS.md)
- [05 — Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md)
- [06 — Errors](./06-ERRORS.md)
- [08 — Validation Rules](./08-VALIDATION.md)
