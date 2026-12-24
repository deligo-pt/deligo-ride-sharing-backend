# 08 - Testing & Postman

All suites refuse any database that is not local and named `throwaway...`, use an isolated Redis
database, and block e-mail, SMS, push, storage and every non-local request. The payment provider is the
mock.

```powershell
# DATABASE_URL and DIRECT_URL point at a migrated, unseeded throwaway database
npm run test:part21              # cancellation, then refunds
npm run test:postman:part21      # Postman folder 21
npm run postman:verify:part21    # structure of folder 21
npm run postman:verify:coverage  # every route has a request, none is stale or repeated
```

| Suite | Covers |
|---|---|
| `test:part21:cancellation` (31) | Reasons, every actor and Ride status, parallel requests, policies and versions, approval, fee types, authorization release, no-shows and their evidence, sharing the fee, disputes, access, privacy, notices, recovery, database guards |
| `test:part21:refunds` (27) | Card, wallet and split refunds, partial and parallel requests, approval limits, provider success, failure, timeout and webhooks, reconciliation, fee sharing with Parts 19 and 20, dispute decisions, access |

## Postman

`21 - Part 21 Cancellation & Refund Management`: 39 requests, run in order, covering all 34 routes.

To run it by hand, start the server and worker with the flags of `scripts/helpers/part21-env.ts`, set the
`part21...Token` variables, and prepare the Rides that `scripts/run-part21-postman.ts` creates:

| Variable | Ride |
|---|---|
| `part21RideId` | Paid by card (20.00), `DRIVER_ASSIGNED`, of the Operator |
| `part21PendingRideId` | Has a cancellation that waits for approval |
| `part21NoShowRideId` | `DRIVER_ARRIVED` for 10 minutes, arrival confirmed by tracking |
| `part21LateRideId` | `DRIVER_ASSIGNED` for 30 minutes, the Driver is far away |
| `part21CompletedRideId` | `COMPLETED` and paid by card |
