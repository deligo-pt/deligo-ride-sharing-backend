# Part 10 — Postman

Part 10 requests are integrated into the existing panel-based unified collection:

- `postman/DeliGo Ride-Sharing API.postman_collection.json`
- `postman/DeliGo-TVDE-Local.postman_environment.json`

The collection name remains **DeliGo Ride-Sharing API**.

## 1. Folders

| Panel | Part 10 folder | Purpose |
|---|---|---|
| `03 - Driver Panel` | `Part 10 - Driver Dispatch Integration` | Go-online refused while ineligible, with structured reasons |
| `04 - TVDE Operator Panel` | `Part 10 - Operator Dispatch Visibility` | Fleet verdict and dispatch-restriction audit |
| `06 - Admin Panel` | `Part 10 - Admin Dispatch Integration` | Global verdict detail and dispatch-restriction audit |

No existing Part 6/7/8/9 request was replaced. The Part 10 folders are new.

## 2. Folder coverage

### Driver

- `PATCH /profile/me { "isAvailable": true }` on a blocked Driver → `403 DRIVER_NOT_ELIGIBLE`
  with structured `errorSources`.

### Operator

- `GET /operator/driver-eligibility/:id` → `TEMPORARILY_BLOCKED` +
  `COMPLIANCE_RESTRICTION_ACTIVE`.
- `GET /operator/driver-eligibility/:id/audit?action=DISPATCH_RESTRICTED` → the restriction row.

### Admin

- `GET /admin/driver-eligibility/:id` → the restricted status and audit.
- `GET /admin/driver-eligibility/:id/audit?action=DISPATCH_RESTRICTED` → the restriction row.

## 3. No new endpoints

Part 10 registers no route. The requests intentionally reuse existing routes with a different role,
body or query. This is the same "intentional variant" convention the collection already uses for
logins and negative tests; it is reported (not failed) by the verifier. Every Part 10 request is
otherwise unique: no duplicate Part 10 folder, request name, endpoint, signature or saved response.

## 4. Environment variables

Part 10 adds only:

`part10BlockedDriverProfileId`, `part10BlockedDriverUserId`, `part10BlockedDriverToken`.

All three are filled by the runner and kept empty in the committed environment. The token is a
dedicated blocked-Driver login, so the Part 10 "go-online refused" request never reuses the seeded
Driver token. No hardcoded email; all ids/tokens use environment placeholders.

## 5. Fixtures

`scripts/helpers/part10-fixtures.ts` creates:

- an otherwise-eligible Driver associated with the seeded Operator, with an approved Vehicle and an
  active assignment;
- a manual `BLOCK` override, so the Driver is `TEMPORARILY_BLOCKED`.

It removes every created row (override, audit, history, assignment, association, vehicle, documents,
profile, account, user) and never edits the seeded ready Driver or its assignment.

## 6. Hygiene rules

- No request or script contains a hardcoded email.
- Tokens and ids come from `{{...}}` placeholders.
- The Admin, Operator and Driver tokens are separate.
- The runner creates its own temporary environment and removes it.
- No duplicate `part10*` environment keys; no `part10*` key collides with another key.

## 7. Commands

```powershell
# Static duplicate/hygiene audit for the Part 10 folders
npm run postman:verify:part10

# Part 10 folders only, with fixtures and cleanup
npm run test:postman:part10
```

Both require a local database and local Redis/stand-in, plus `npm run seed:dev` for the seeded
Operator owner and Admin.
