# Part 14 - Postman

## 1. Collection

Folder: **14 - Part 14 Ride Matching & Dispatch** in
`postman/DeliGo Ride-Sharing API.postman_collection.json`.

The folder contains 34 end-to-end requests (93 assertions) using isolated Part 14 fixtures (two
eligible Drivers, Admin, fresh Customer via OTP) supplied by the runner or manual setup:

```text
00 Driver sets dispatch availability online
01 Second Driver goes offline
02 Driver sends fresh location near pickup
03 Driver reads own dispatch status
04 Customer creates a ride for dispatch
05 Driver lists own active dispatch offers
06 Second Driver does not see first Driver offer
07 Second Driver cannot accept another Driver offer
08 Driver accepts own dispatch offer
09 Duplicate accept is idempotent
10 Second Driver cannot take over assigned ride
11 Driver reads dispatch status while assigned
12 Admin lists dispatch sessions for the ride
13 Admin reads dispatch session details
14 Admin reads ride dispatch attempts
14b Customer cancels the assigned ride after dispatch verification
14c First Driver goes offline after ride cancellation
15 Driver cannot call Admin dispatch APIs
16 Second Driver sets availability online
17 Second Driver sends fresh location near pickup
18 Customer creates a ride for rejection scenario
19 Second Driver lists offers to capture reject offer
20 Second Driver rejects own offer
21 Duplicate reject is idempotent
22 Driver cannot accept a rejected offer
23 Customer cancels the rejection-scenario ride
24 Customer creates a ride for Admin stop and retry
25 Admin stops dispatch for active searching ride
26 Admin retries dispatch for active searching ride
27 Admin retry fails while dispatch session is active
28 Customer cancels the retried ride
29 Admin retry is rejected for terminal ride
30 Unknown offer reject returns OFFER_NOT_FOUND
31 Second Driver sets dispatch availability offline
```

Environment keys are Part 14-specific and added once, with no duplicate keys or duplicate request
names (and every request has `response: []` with no saved example responses):

- `part14CustomerToken`, `part14DriverToken`, `part14SecondDriverToken`, `part14AdminToken`
- `part14DriverProfileId`, `part14SecondDriverProfileId`, `part14UnknownOfferId`
- `part14RideId`, `part14OfferId`, `part14SessionId`, `part14RejectRideId`, `part14RejectOfferId`,
  `part14StopRideId`, `part14StopSessionId`, `part14RetriedSessionId`
- reuse existing `baseUrl`/`runId` variables.

## 2. Running

```bash
# audit folder uniqueness + required requests + env variables (no DB needed)
npm run postman:verify:part14

# start/seed local throwaway DB, then:
npm run test:postman:part14

# full unified collection
npm run test:postman:full
```

The Part 14 runner (`scripts/run-part14-postman.ts`) creates Part 14 fixtures in the local throwaway
DB, signs in tokens through the real auth endpoints, runs Newman against an in-process API and
removes its temp reports/fixtures afterwards. The manual `postman/postman_guide.md` includes a Part
14 section with the same flow and zero duplicated collection/environment artifacts.
