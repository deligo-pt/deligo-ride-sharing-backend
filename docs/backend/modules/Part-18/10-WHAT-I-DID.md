# 10 - What I Did

Decisions confirmed before coding: keep the User-keyed wallet and add owner fields; build top-up,
wallet payment and split payment all behind flags that default to off; limits 5/500/1000 with no
expiry and no withdrawal; every manual adjustment through maker-checker; Parts 19 and 20 get only the
generic ledger API; no Driver or Operator wallets.

Delivered: schema and migrations with backfill and database guards; `LedgerService`; the wallet engine
(`applyMovement` under a row lock, idempotent by key, status policy); top-up, payment, reservation,
refund, adjustment, admin and query services; Part 17 hooks (nullable `rideId`, `purpose`,
`createWalletTopUpPayment`, `recordWalletPayment`, split `externalAmount`); event consumers; the
reconciliation, maintenance and report services; the `wallet-maintenance` queue wired into `server.ts`
and `worker.ts`; the legacy ride-creation and customer-lifecycle wallet checks now use available,
reserved and pending balances; the tests, Postman folder and docs.

Fixes found while testing: a zero-amount check constraint that blocked pending top-ups and
reservations (new migration), the approvals route not declaring the wallet checker permission, and an
older wallet test that assumed a mutable currency.

Boundaries: no withdrawals, no Driver or Operator wallets, no promotional credit issuing, no refund
eligibility (Part 21), no earnings or settlement (Parts 19 and 20).
