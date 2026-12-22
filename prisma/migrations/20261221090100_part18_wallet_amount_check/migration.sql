-- Part 18: a wallet transaction that does not move the ledger balance has a zero amount. That is a
-- reservation or its release, and a top-up that is still pending or never completed. A completed
-- or reversed row that moves money keeps the non-zero rule.
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_amount_non_zero";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_amount_non_zero"
  CHECK (
    "amount" <> 0
    OR "type" IN ('RESERVATION', 'RELEASE')
    OR "status" IN ('PENDING', 'PROCESSING', 'FAILED', 'CANCELLED')
  );
