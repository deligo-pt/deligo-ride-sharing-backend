# Part 18 — Wallet & Transaction Management System

Backend documentation for Part 18: the Customer wallet, the single double-entry ledger (ADR-013),
wallet top-up through Part 17, wallet and split payment of a ride, reservations, wallet refunds,
approved manual adjustments, reversals, wallet reconciliation, maintenance jobs and monitoring.

Part 18 owns wallet balances and the ledger. Part 17 owns payments and gateways, Part 21 owns
refund eligibility, Parts 19 and 20 own Driver earnings and Operator settlement and only post
journals through the generic ledger API. `customerId` means `CustomerProfile.id` (ADR-001). Events
use ADR-004 `lowercase.dotted` names through `outbox_events`.

| Document | Contents |
|---|---|
| [01 - Database Schema](./01-DATABASE-SCHEMA.md) | Models, enums, constraints, triggers, migrations |
| [02 - Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Environment keys, feature flags, chart of accounts |
| [03 - API Endpoints](./03-API-ENDPOINTS.md) | Customer and admin endpoints, internal operations, events |
| [04 - Workflows](./04-WORKFLOWS.md) | Top-up, wallet payment, split payment, refund, adjustment, reconciliation |
| [05 - Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Role matrix, permission codes, maker-checker |
| [06 - Errors](./06-ERRORS.md) | Error codes and HTTP statuses |
| [07 - Testing](./07-TESTING.md) | `test:part18`, Postman runner, local isolated infrastructure |
| [08 - Validation](./08-VALIDATION.md) | Request validation rules |
| [09 - Postman](./09-POSTMAN.md) | The Part 18 folder, environment variables, runner |
| [10 - What I Did](./10-WHAT-I-DID.md) | Delivered scope, decisions and boundaries |

## Quick summary

- **Wallet:** the existing User-keyed `Wallet` gained `ownerType`, `ownerId` (the `CustomerProfile.id`
  for customers), `walletType`, `status`, `reservedBalance` and `pendingBalance`. Existing
  non-customer wallets stay `LEGACY_USER_WALLET` so referral rewards keep working. Currency is EUR and
  immutable.
- **Balances:** `balance` is the ledger balance (the sum of `wallet_transactions.amount`),
  `reservedBalance` is held funds, `pendingBalance` is the sum of pending top-ups. Available balance
  is `balance - reservedBalance`.
- **Ledger:** `ledger_accounts`, `ledger_transactions` and `ledger_entries`. Journals are balanced
  (deferred constraint trigger), entries are immutable, mistakes are corrected by a mirroring journal.
- **Top-up:** a pending `WalletTransaction` plus a Part 17 `Payment` (`purpose=WALLET_TOP_UP`). The
  wallet is credited only from a trusted `payment.captured` or `payment.succeeded` event, with the
  payment re-read from the database. A frontend callback never credits anything.
- **Wallet payment:** an atomic debit plus a Part 17 `Payment` with `provider=WALLET`. A split payment
  reserves the wallet part and creates a Part 17 payment for the remainder.
- **Adjustments:** every manual adjustment goes through `WALLET_MANUAL_ADJUSTMENT` maker-checker; the
  maker cannot approve their own request.
- **Feature flags:** top-up, wallet payment and split payment are all off by default.
- **Workers:** one BullMQ `wallet-maintenance` scheduler runs reservation expiry, pending top-up
  recovery, split payment recovery and scheduled reconciliation.
