# 07 – Testing

All integration tests use a local throwaway PostgreSQL database whose name starts with `throwaway`,
local Redis and mocked/disabled external providers (`scripts/helpers/local-only-env.ts`). Never run
them against production or hosted databases.

## Required environment

```powershell
$env:NODE_ENV = 'development'
$env:DATABASE_URL = 'postgresql://postgres:postgrespassword@127.0.0.1:5433/throwaway_deligo_test?schema=public'
$env:DIRECT_URL = $env:DATABASE_URL
$env:REDIS_URL = 'redis://127.0.0.1:6379'
npx prisma migrate deploy
npm run seed:dev
```

## Part 16 suite

`npm run test:part16` (`scripts/test-part16-pricing.ts`) covers:

- 16A pure calculator determinism, minimum fare, waiting charge separation, discount-before-tax
  ordering, component sum equals total, Decimal rounding.
- 16B config create/list/get/update DRAFT, activation via Maker-Checker + audit + history, invalid
  values, unauthorized access, double activation rejection.
- 16C estimate persistence with `CustomerProfile.id` ownership + snapshot + `fare.quote.created`,
  determinism, ownership/retrieval/acceptance, expired quote handling, single-use Ride consumption.
- 16D completion hint validation caps, verified Part 15 GPS history, authoritative Ride timestamps,
  waiting separation + `FareWaitingCharge`, immutable snapshot + immutable DB row, `fare.final.calculated`
  payload/idempotency, replay without recalculation/duplicate events, routing fallback ignores driver
  hints, MANUAL_REVIEW policy flags issue, role-scoped fare read (customer/driver/operator/fleet/admin).
- 16E adjustment create/audit/event/replay/conflict, permissions/reason/amount/below-zero validation,
  concurrent adjustments serialized.
- 16F final/adjusted event payload contracts.
- 16G maintenance: quote expiry, scheduled config activation, recovery, reconciliation payment/event
  issues, admin monitoring snapshot.
- 16D/16H security: cross-customer quote/fare access, unprivileged Driver/admin, unauthorized config
  and adjustment operations.

## Affected existing suites

- `npm run test:part13` – Ride lifecycle with new Part 16 final fare integration.
- `npm run test:ride` – end-to-end estimate → request → complete with promo/tax/new order.
- `npm run test:ride-p0` – emergency/suspension/Socket.IO P0 regression.
- `npm run test:ride-alignment`, `npm run test:maker-checker`, `npm run test:driver-eligibility`,
  `npm run test:referral-reward`, `npm run test:dispatch-integration`.

## Quality gates

```powershell
npm run type-check
npm run type-check:scripts
npm run lint
npm run format:check
npm run test:part16
```

Newman/Postman commands and folder coverage are documented in [09 - Postman](./09-POSTMAN.md).
Local fixture helper for the Postman folder: `postman/part16-fixture-setup.ts`. Verify the folder
with `npm run postman:verify:part16`.
