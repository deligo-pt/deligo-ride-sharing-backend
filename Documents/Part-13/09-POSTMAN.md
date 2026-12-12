# Part 13 - Postman

## 1. Collection

Folder: **13 - Part 13 Ride Management** in
`postman/DeliGo Ride-Sharing API.postman_collection.json`.

It contains 23 requests:

```text
00 Driver goes online
01 Driver location near pickup
02 Customer creates a ride (idempotent)
03 Idempotent replay returns the same ride
04 Customer reads the ride
05 Customer tracking
06 Driver accepts the dispatch offer
07 Driver is arriving
08 Driver arrived
09 Driver starts the ride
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
```

## 2. Environment keys

`postman/DeliGo-TVDE-Local.postman_environment.json` adds:

| Key | Set by |
|---|---|
| `part13RideId` | Request 02 / 21 |
| `part13RideReference` | Request 02 |
| `part13CancelRideId` | Request 21 |
| `part13CustomerToken` | The isolated Part 13 customer |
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
folders cannot invalidate the ride flow.

## 4. Notes

- The idempotency key is `part13-{{runId}}-create`, unique per run.
- The first creation replays the same ride; the header `Idempotent-Replay: true` proves it.
- Completion is deliberately idempotent; request 12 expects `alreadyCompleted: true`.
- The Operator/Fleet tests only require scoping and masking; Fleet Manager may legitimately receive
  `403` when the membership lacks `DRIVER_VIEW`, so the assertion accepts 200 or 403.
- Run the **full** collection on a freshly migrated and seeded throwaway database: earlier folders
  intentionally mutate the seeded Driver's assignment, while Part 13 uses its own isolated fixture.
