# Part 7 — Postman Collection and Environment

**Status:** Phase 5

The Part 7 package contains a standalone executable collection and environment:

- `Part-7-Vehicle-Management.postman_collection.json`
- `Part-7-Local.postman_environment.json`

The collection has **40 requests in 5 folders** and is designed to be executed in one run with
Newman.

---

## 1. Folders

| Folder | Requests | Purpose |
|---|---|---|
| `00 - Setup & Logins` | 5 | Operator, full/limited Fleet Managers, Admin and Driver tokens |
| `01 - Vehicles and Documents` | 12 | create DRAFT, list/get/update, upload documents, submit |
| `02 - Review and Approval` | 11 | document review, mandatory reasons, replacement, verification, approval |
| `03 - Lifecycle` | 9 | suspension, reinstatement, deactivation, reactivation, rejection, resubmission |
| `04 - Driver Read-only and History` | 3 | read-only Driver check and final history |

Every request has:

- a description;
- expected status assertions;
- response-shape assertions where useful;
- automatic token/document/vehicle-id capture.

---

## 2. Runner

```powershell
npm run test:postman:vehicle
```

The runner `scripts/run-part7-postman.ts`:

1. verifies the seeded Operator, Fleet Manager, Admin and Driver;
2. verifies the seeded Fleet Manager has all Part 7 vehicle permissions;
3. creates one temporary `VEHICLE_VIEW`-only Fleet Manager;
4. starts the API in-process with the test Redis stand-in;
5. writes a temporary environment with a unique plate and VIN;
6. runs the collection with Newman;
7. removes the temporary vehicle, documents, Fleet Manager and related notifications.

Safety:

- refuses `NODE_ENV=production`;
- refuses a non-local database unless `ALLOW_HOSTED_DB_TEST=true`.

Latest result:

```text
requests    40   failed 0
assertions  85   failed 0
Part 7 Postman collection passed.
```

---

## 3. Structural verification

```powershell
npm run postman:verify:part7
```

Checks:

- both JSON files parse;
- five expected top-level folders;
- every expected Part 7 endpoint appears;
- every request has a description and test script;
- every request uses `{{baseUrl}}`;
- every `{{variable}}` exists in the environment.

Latest result:

```text
Part 7 Postman verification passed: 40 requests across 5 folders.
```

---

## 4. Environment values

| Variable | Purpose |
|---|---|
| `baseUrl` | API base URL |
| `ownerEmail`, `ownerPassword` | TVDE Operator owner login |
| `fmEmail`, `fmPassword` | full-permission Fleet Manager |
| `fmLimitedEmail`, `fmLimitedPassword` | `VEHICLE_VIEW`-only Fleet Manager |
| `adminEmail`, `adminPassword` | Admin login |
| `driverEmail`, `driverPassword` | Driver read-only check |
| `ownerToken`, `fmToken`, `fmLimitedToken`, `adminToken`, `driverToken` | captured by login requests |
| `vehicleId` | captured by create vehicle |
| `registrationDocId`, `insuranceDocId`, `insuranceDocV2Id`, `inspectionDocId` | captured by document requests |
| `vehiclePlate`, `vehicleVin` | unique vehicle identity; set by the runner |
| `vehicleIssuedAt`, `vehicleExpiryDate` | document/vehicle dates |
| `vehicleRegistrationUrl`, `vehicleInsuranceUrl`, `vehicleInsuranceV2Url`, `vehicleInspectionUrl` | storage URLs |
| `vehicleRejectionReason`, `documentRejectionReason` | mandatory rejection reasons |

The default `baseUrl` is `http://localhost:5000/api/v1`. Change it if the server uses another port.

---

## 5. Manual use

1. Run `npm run seed:dev`.
2. Apply migrations.
3. Import the collection and environment into Postman.
4. Set `vehiclePlate` and `vehicleVin` to unused values.
5. Run `00 - Setup & Logins` first.
6. Execute folders in order.

The collection creates data but has no delete endpoint. Use a development database, or let the
runner clean up its uniquely prefixed vehicle.

---

## 6. Collection placement

The Part 7 package provides a standalone executable collection in `postman/`. The Registration &
Approval collection in the same folder is intentionally scoped to registration and approval and
does not include Part 7 requests. `npm run postman:verify` verifies the standalone Part 6
collection; `npm run postman:verify:part7` verifies this standalone Part 7 package.
