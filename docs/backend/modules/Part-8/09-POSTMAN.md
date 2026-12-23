# Part 8 — Postman

The Part 8 requests are integrated into the existing panel-based unified collection:

- `postman/DeliGo Ride-Sharing API.postman_collection.json`
- `postman/DeliGo-TVDE-Local.postman_environment.json`

The collection name remains **DeliGo Ride-Sharing API**.

## 1. Folders

| Panel | Part 8 folder | Purpose |
|---|---|---|
| `04 - TVDE Operator Panel` | `Part 8 - Operator Assignment Management` | Setup, candidates, create, list/detail, suspend/reactivate, change, terminate, negatives |
| `05 - Fleet Manager Panel` | `Part 8 - Fleet Manager Assignment Access` | Full Fleet Manager create/read/lifecycle, limited Fleet Manager boundaries |
| `06 - Admin Panel` | `Part 8 - Admin Assignment Oversight` | Read-only list/detail/history and Admin write rejection |

## 2. Operator folder coverage

Setup (manual runs only; the automated runner pre-creates fixtures and skips these):

- find the seeded ready Driver;
- find/free the seeded live assignment;
- find the compliant seeded Vehicle;
- find the free Driver profile and existing association;
- log in the free Driver, invite, accept and confirm when no active association exists.

Positive flow:

- list eligible Drivers and Vehicles;
- create an ACTIVE assignment;
- get detail with `isOperationallyValid=true`;
- list filtered assignments;
- duplicate conflict;
- suspend and verify `ASSIGNMENT_SUSPENDED` in `invalidityReasons`;
- duplicate while suspended;
- reactivate;
- read the audit trail;
- change to the secondary Driver and verify `previousAssignmentId`;
- verify the old row is `REPLACED` and points to its successor;
- read assignment history for the previous Driver;
- terminate;
- verify Driver and Vehicle are available again.

Negative tests:

- unapproved Vehicle;
- expired insurance;
- expired inspection;
- expired TVDE registration;
- expired driving licence;
- missing IMT/CMTVDE registration;
- missing Driver documents;
- Driver not associated with the Operator;
- Vehicle from another Operator (`404`);
- read-only Fleet Manager create (`403`).

## 3. Fleet Manager folder

- list eligible Drivers with `ASSIGNMENT_VIEW`;
- create with `ASSIGNMENT_CREATE`;
- get, suspend, reactivate, terminate with the matching permissions;
- limited Fleet Manager list/create refusal (`403`).

## 4. Admin folder

- list assignments filtered by `operatorId`;
- get detail with validity and history;
- read per-assignment history;
- list assignment history;
- reject Admin create/suspend/terminate through Operator routes (`403`).

## 5. Environment variables

Part 8 adds:

`assignmentId`, `assignmentPreviousId`, `part8SeedAssignmentId`,
`part8PrimaryDriverProfileId`, `part8PrimaryDriverEmail`, `part8PrimaryVehicleId`,
`part8PrimaryVehiclePlate`, `part8SeededVehiclePlate`, `part8SecondaryDriverProfileId`,
`part8SecondaryDriverEmail`, `part8SecondaryAssociationId`, `part8SecondaryAssociationActive`,
`part8UnapprovedVehicleId`, `part8ExpiredInsuranceVehicleId`, `part8ExpiredInspectionVehicleId`,
`part8ExpiredTvdeVehicleId`, `part8ExpiredLicenceDriverProfileId`, `part8MissingImtDriverProfileId`,
`part8MissingDocumentsDriverProfileId`, `part8UnassociatedDriverProfileId`,
`part8ForeignVehicleId`, `part8ForeignVehiclePlate`, `part8FmAssignmentId`,
`part8AdminAssignmentId`, and the reason/notes defaults.

The environment also stores role-specific refresh tokens:
`adminRefreshToken`, `customerRefreshToken`, `driverRefreshToken`, `operatorRefreshToken`.
This prevents one portal’s refresh from overwriting another portal’s session.

## 6. Hygiene rules

- No request or script contains a hardcoded email address.
- Emails come from `{{...}}` environment placeholders.
- Setup requests use `if (!pm.environment.get(...))` before writing variables.
- Fixtures are generated per run by `run-part8-postman.ts` and cleaned up.
- The full-collection runner creates its own temporary environment; it does not modify the
  committed environment file.
- Generated Newman reports and temporary environments are removed after the run.

## 7. Commands

```powershell
# Part 8 folders only, with fixtures and cleanup
npm run test:postman:part8

# Entire unified collection
npm run test:postman:full
```

Both runners require a local database and local Redis. `test:postman:full` also needs the local OTP
fallback (development) and uses a unique forwarded IP per request to avoid shared rate-limit
buckets.
