# Part 13 - Postman

## 1. Collection

Folder: **13 - Part 13 Ride Management** in
`postman/DeliGo Ride-Sharing API.postman_collection.json`.

It contains 46 requests:

```text
00 Driver goes online
01 Driver location near pickup
02 Customer creates a ride (idempotent)
03 Idempotent replay returns the same ride
04 Customer reads the ride
05 Customer tracking
06 Driver accepts the dispatch offer
06b Second Driver takeover is rejected
07 Driver is arriving
07b Arrival far from pickup is rejected
08 Driver arrived
09 Driver starts the ride
09b Completion rejects untrusted distance
10 Duplicate start is rejected
11 Driver completes the ride
12 Duplicate completion is idempotent
13 Driver has no current ride
14 Admin searches the ride by reference
15 Admin reads the immutable status history
16 Operator lists its rides
17 Fleet Manager lists permitted rides
18 Admin ride metrics
19 Unknown ride returns RIDE_NOT_FOUND
20 Invalid coordinates are rejected
21 Customer creates a second ride (cancellation)
22 Customer cancellation is recorded
23 IDOR: another customer cannot read the ride
24 Idempotency key reuse with another payload is rejected
25 Operator reads ride detail
26 Fleet Manager reads ride detail
27 Create ride for Admin reassignment
28 First Driver accepts the reassignment ride
29 Admin reassigns to the second Driver
30 Admin cancels the reassigned ride
30c Second Driver location
30b Second Driver goes online
31 Create ride for exceptional cancellation
32 Second Driver accepts the exceptional ride
33 Second Driver is arriving
34 Second Driver arrived
35 Second Driver starts the exceptional ride
36 Admin exceptional cancellation requires the flag
37 Admin exceptional IN_PROGRESS cancellation succeeds
38 Create ride for Driver cancellation
39 Second Driver accepts the driver-cancel ride
40 Driver cancels the ride
```

## 2. Environment keys

`postman/DeliGo-TVDE-Local.postman_environment.json` adds:

| Key | Set by |
|---|---|
| `part13RideId` | Request 02 / 21 |
| `part13RideReference` | Request 02 |
| `part13CancelRideId` | Request 21 |
| `part13AdminRideId`, `part13ExceptionalRideId`, `part13DriverCancelRideId` | Requests 27 / 31 / 38 |
| `part13CustomerToken`, `part13OtherCustomerToken` | The isolated Part 13 customers |
| `part13SecondDriverToken`, `part13SecondDriverProfileId` | The second eligible Driver fixture |
| `part13DriverToken`, `part13OperatorToken`, `part13FleetManagerToken`, `part13AdminToken` | The isolated Part 13 fixtures |

The folder deliberately does not reuse the shared `customerToken`/`driverToken`/... because earlier
session tests in the full collection may revoke them. Both runners create a fresh customer and a
fully eligible, isolated Operator/Driver/Vehicle/Fleet/Admin fixture, then clean them up.

## 3. Runners

```bash
npm run postman:verify:part13   # duplicate/required-endpoint audit
npm run test:postman:part13     # starts the API in-process, signs in fixtures, runs the folder
npm run test:postman:full       # full unified collection, includes this folder
```

`run-part13-postman.ts` creates a fresh customer through the development OTP (`123456`), creates an
isolated eligible Operator/Driver/Vehicle/Fleet/Admin fixture (`scripts/helpers/part13-fixtures.ts`),
runs the folder with Newman, then removes every fixture, ride and temporary report. The full runner
(`run-full-postman.ts`) does the same before Newman and passes the same `part13*` tokens, so earlier
folders cannot invalidate the ride flow. Latest results: Part 13 = 46 requests / 49 assertions; full
collection = 279 requests / 697 assertions; both 0 failures.

## 4. Notes

- The idempotency key is `part13-{{runId}}-create`, unique per run.
- The first creation replays the same ride; the header `Idempotent-Replay: true` proves it.
- Request 06b proves a second Driver cannot take over the active assignment; 07b proves the arrival
  radius; 09b proves untrusted final telemetry is rejected without closing the ride.
- Request 22 asserts the Customer projection hides `cancelledById`/`cancellationNote`; request 37
  asserts the Admin projection still exposes them.
- Completion is deliberately idempotent; request 12 expects `alreadyCompleted: true`.
- The Operator/Fleet tests only require scoping and masking; Fleet Manager may legitimately receive
  `403` when the membership lacks `DRIVER_VIEW`, so the assertion accepts 200 or 403.
- Run the **full** collection on a freshly migrated and seeded throwaway database: earlier folders
  intentionally mutate the seeded Driver's assignment, while Part 13 uses its own isolated fixture.
