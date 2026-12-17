# 09 - Postman

Part 15 is integrated into the existing production Postman assets; there are no duplicate
collection/environment files.

- Collection: `postman/DeliGo Ride-Sharing API.postman_collection.json`
  - Folder: `15 - Part 15 Real-Time Location Tracking` (19 requests, tests on each, no saved example
    responses).
- Environment: `postman/DeliGo-TVDE-Local.postman_environment.json`
  - Added unique `part15*` keys:
    `part15CustomerToken`, `part15OtherCustomerToken`, `part15DriverToken`,
    `part15OperatorToken`, `part15FleetManagerToken`, `part15AdminToken`,
    `part15DriverProfileId`, `part15RideId`, `part15OtherDriverId`, `part15Latitude`,
    `part15Longitude`, `part15Sequence`, `part15Timestamp`, `part15GeofenceId`.

## Requests covered

1. `00 - Driver submits GPS location` (validates acceptance/cache/Part 14 GEO)
2. `01 - Driver reads current location`
3. `02 - Driver reads location tracking status`
4. `03 - Driver cannot disable tracking during an active Ride` (409)
5. `04 - Invalid GPS coordinates are rejected` (400/422)
6. `05 - Legacy location endpoint uses the validated pipeline`
7. `06 - Customer gets initial Ride tracking snapshot`
8. `07 - Customer gets Ride tracking status`
9. `08 - Other Customer cannot access another Customer Ride tracking`
10. `09 - Operator lists own Driver locations`
11. `10 - Operator cannot read another Operator Driver`
12. `11 - Fleet Manager lists permitted Driver locations`
13. `12 - Fleet Manager reads permitted Driver location`
14. `13 - Admin lists platform Driver locations`
15. `14 - Admin reads Driver location history`
16. `15 - Admin reads location monitoring`
17. `16 - Admin creates a geofence`
18. `17 - Admin updates the geofence`
19. `18 - Customer cannot submit Driver GPS location`

## Commands

```bash
npm run postman:verify:part15       # duplicate/completeness audit (no DB/Redis)
npm run test:postman:part15         # Newman runner (local throwaway PG + Redis)
npm run postman:verify:part13
npm run postman:verify:part14
npm run test:postman:part13
npm run test:postman:part14
npm run test:postman:full
```

The runner creates isolated fixtures (Driver online, Customer + another Customer, approved Operator
scope, Fleet Manager with `DRIVER_VIEW`, Admin with location permissions, tracking Ride, foreign
Driver), injects tokens/IDs into a temporary environment copy, runs Newman on the folder, reports
assertion totals and cleans temporary artifacts.
