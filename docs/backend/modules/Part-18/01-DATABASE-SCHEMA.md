# 01 - Database Schema

Migrations: `20261221090000_part18_wallet_ledger` and `20261221090100_part18_wallet_amount_check`.
Schema files: `prisma/schema/users.prisma` (Wallet, WalletTransaction, enums) and
`prisma/schema/wallet.prisma` (ledger and the rest). `payment.prisma` gained `PaymentPurpose`.

## Models

| Model | Table | Purpose |
|---|---|---|
| `Wallet` | `wallets` | One per user. `walletReference` (`WLT-…`), `ownerType` (`CUSTOMER`/`USER`), `ownerId`, `walletType` (`CUSTOMER_WALLET`/`LEGACY_USER_WALLET`), `balance`, `reservedBalance`, `pendingBalance`, `currency`, `status`, `statusReason`, `statusChangedAt/By`. Unique `[ownerType, ownerId, walletType, currency]`. |
| `WalletTransaction` | `wallet_transactions` | Business record of one wallet operation. `transactionReference` (`WTX-…`), `type`, `status`, `direction`, signed `amount` (balance effect), `grossAmount`, `reservedDelta`, `sourceType/sourceId`, links to ride/payment/refund/original transaction/reservation/ledger transaction, unique `idempotencyKey`. |
| `LedgerAccount` | `ledger_accounts` | Chart of accounts (seeded, see 02). |
| `LedgerTransaction` | `ledger_transactions` | A balanced journal. Unique `idempotencyKey`, optional `reversalOfId`. |
| `LedgerEntry` | `ledger_entries` | One debit or credit line. Immutable. `walletId` set only on the Customer Wallet Liability leg. |
| `WalletReservation` | `wallet_reservations` | Funds held for a split payment. `ACTIVE`, `CONSUMED`, `RELEASED`, `EXPIRED`. |
| `WalletAdjustment` | `wallet_adjustments` | The requested manual adjustment tied to its maker-checker request. |
| `WalletReconciliationRun` / `WalletReconciliationRecord` | `wallet_reconciliation_*` | Runs and per-discrepancy findings (`occurrences`, escalation). |

## Database rules

- `wallets`: balance, reserved and pending are non-negative; `reservedBalance <= balance`; currency
  and ownership are immutable; ownership defaults are derived by trigger.
- `wallet_transactions`: gross and amount signs are checked. A zero `amount` is allowed only for a
  reservation or release, or a top-up that is pending, processing, failed or cancelled.
- `ledger_entries` cannot be updated or deleted. Journals must balance at commit
  (`ledger_journal_balanced`, a deferred constraint trigger).
- `payments.rideId` is nullable (a top-up has no ride); `purpose` and `walletTransactionReference`
  (unique) tie a top-up payment to its wallet transaction.
- Test cleanup only: the GUC `app.ledger_purge='on'` lets `scripts/helpers/purge-wallet-ledger.ts`
  delete ledger rows. Application code never sets it.

## Backfill

The migration backfills wallet ownership (customers become `CUSTOMER_WALLET`, everyone else
`LEGACY_USER_WALLET`), fills the new transaction columns, and posts a ledger journal for every
historical wallet transaction so that `balance` equals the ledger sum from the start.
