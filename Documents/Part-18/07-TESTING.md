# 07 - Testing

All tests use a local throwaway PostgreSQL (database name starts with `throwaway`), local Redis and
the mock payment provider. `scripts/helpers/local-only-env.ts` refuses to run otherwise. No real
credentials, payments or production data are used.

| Command | Covers |
|---|---|
| `npm run test:part18` | 25 checks: wallet creation and ownership, balance and history, top-up (idempotency, ranges, capture credit, cancel, max balance), wallet payment (replay, ownership, insufficient funds, concurrency), split payment (reserve, consume, release, expiry), refunds, reversal, admin permissions, maker-checker adjustment, status policy, ledger balance and immutability, reconciliation, maintenance, report |
| `npm run test:wallet-ledger` | Legacy ledger engine invariants (updated for immutable currency and the purge helper) |
| `npm run test:postman:part18` | The Part 18 Newman folder in-process |
| `npm run postman:verify:part18` | Static audit of the folder (no duplicates, variables defined) |

Cleanup of wallet data uses `scripts/helpers/purge-wallet-ledger.ts`, which sets `app.ledger_purge`
inside one transaction. Admin accounts named by append-only audit entries are kept.
