# 08 - Testing & Postman

All suites refuse any database that is not local and named `throwaway...`, use an isolated Redis
database, and block e-mail, SMS, push, storage and every non-local request. The payout provider is the mock.

```powershell
# DATABASE_URL and DIRECT_URL point at a migrated and seeded throwaway database
npm run test:part19              # earnings, then payouts
npm run test:postman:part19      # Postman folder 19
npm run test:postman:coverage    # Postman folder 99
npm run test:postman:all         # every Postman folder
npm run postman:verify:part19    # structure of folder 19
npm run postman:verify:coverage  # every route has a request, none is stale or repeated
```

| Suite | Covers |
|---|---|
| `test:part19:earnings` (31) | Calculation for each policy type, versioning, duplicate and parallel events, availability, hold, adjustments, refunds, Operator change, access, recovery, reconciliation |
| `test:part19:payouts` (29) | Destinations, flags, limits, ten parallel requests, approval modes, success, failure, timeout, retry, webhooks, override, returned transfers, debts, access |

## Postman

- `19 - Part 19 Driver Earnings & Payouts`: 61 requests, run in order, covering all 52 routes and the
  approvals between two administrators.
- `99 - Remaining API Endpoints`: 163 requests for older routes that had none.

To run folder 19 by hand, start the server with the flags of `scripts/helpers/part19-env.ts`, set the
four `part19...Token` variables, and use a Driver with an available balance of at least 20.00. After
"approves the payout", wait for the maintenance job to send it.
