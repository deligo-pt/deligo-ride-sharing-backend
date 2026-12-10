-- Wallet ledger hardening.
--
-- Nothing in the application wrote to "wallet_transactions" before this migration, so the table is
-- expected to be empty. The statements below are still written to be safe on a table that is not:
-- a value that cannot be converted, or a row that breaks a new CHECK, makes the migration fail and
-- roll back as a whole. It never rewrites or discards ledger data.

-- CreateEnum
CREATE TYPE "WalletTransactionType" AS ENUM ('REFERRAL_REWARD', 'ADJUSTMENT');

-- AlterTable: new ledger columns.
ALTER TABLE "wallet_transactions"
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'EUR',
  ADD COLUMN "balanceAfter" DECIMAL(12,2),
  ADD COLUMN "idempotencyKey" TEXT;

-- A row that already exists keeps the currency of the wallet it belongs to.
UPDATE "wallet_transactions" AS t
SET "currency" = w."currency"
FROM "wallets" AS w
WHERE w."id" = t."walletId";

-- AlterTable: "type" becomes an enum. Fails (and rolls back) if a row holds any other value.
ALTER TABLE "wallet_transactions"
  ALTER COLUMN "type" TYPE "WalletTransactionType" USING ("type"::"WalletTransactionType");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_idempotencyKey_key" ON "wallet_transactions"("idempotencyKey");

-- The ledger is not deleted along with a wallet: deleting a wallet that has history is refused.
ALTER TABLE "wallet_transactions" DROP CONSTRAINT "wallet_transactions_walletId_fkey";
ALTER TABLE "wallet_transactions"
  ADD CONSTRAINT "wallet_transactions_walletId_fkey"
  FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Wallets are in euro. Only an empty wallet is relabelled: a USD wallet that holds money, or has
-- ledger history, keeps its currency and WalletService refuses to mix currencies.
ALTER TABLE "wallets" ALTER COLUMN "currency" SET DEFAULT 'EUR';
UPDATE "wallets" AS w
SET "currency" = 'EUR'
WHERE w."currency" = 'USD'
  AND w."balance" = 0
  AND NOT EXISTS (SELECT 1 FROM "wallet_transactions" AS t WHERE t."walletId" = w."id");

-- Prisma does not model CHECK constraints, so they exist only here.
ALTER TABLE "wallets"
  ADD CONSTRAINT "wallets_balance_non_negative" CHECK ("balance" >= 0);
ALTER TABLE "wallet_transactions"
  ADD CONSTRAINT "wallet_transactions_amount_non_zero" CHECK ("amount" <> 0);
