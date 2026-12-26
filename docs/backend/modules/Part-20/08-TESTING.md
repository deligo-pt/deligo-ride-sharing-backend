# 08 - Testing & Postman

All suites refuse any database that is not local and named `throwaway...`, use an isolated Redis
database, and block e-mail, SMS, push, storage and every non-local request. The provider is the mock.

```powershell
# DATABASE_URL and DIRECT_URL point at a migrated, unseeded throwaway database
npm run test:part20              # revenue, then settlements
npm run test:postman:part20      # Postman folder 20
npm run postman:verify:part20    # structure of folder 20
npm run postman:verify:coverage  # every route has a request, none is stale or repeated
```

| Suite | Covers |
|---|---|
| `test:part20:revenue` (31) | Agreements and versions, calculation per type, duplicate and parallel events, payable and ledger, holds, adjustments, refunds, chargebacks, access, recovery |
| `test:part20:settlements` (29) | Accounts, configuration, periods, conditions, parallel requests, approval modes, success, failure, timeout, crash, retry, webhooks, reversal, schedule, reports, reconciliation, database guards |

## Postman

`20 - Part 20 Operator Revenue & Settlement`: 52 requests, run in order, covering all 42 routes and the
approvals between two administrators.

To run it by hand, start the server and worker with the flags of `scripts/helpers/part20-env.ts`, set
the four `part20...Token` variables, `part20OperatorId` and `part20NewOperatorId` (an Operator without
an agreement), and use an Operator with an available payable of at least 20.00. The runner makes the
mock provider refuse the first transfer; by hand that transfer succeeds, so "sees the failed transfer"
and "retries the settlement" fail their checks.
