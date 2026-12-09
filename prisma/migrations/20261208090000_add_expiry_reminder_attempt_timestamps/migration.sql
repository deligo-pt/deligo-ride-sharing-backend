-- Part 11, retry reliability: two nullable timestamps on the expiry reminder ledger. Additive only:
-- no existing row, column, index or constraint is changed, and existing rows get NULL in both.
--
-- "firstAttemptAt": when the provider was first called for the row (the email idempotency window).
-- "holdStartedAt":  when a provider configuration or authentication hold began.

-- AlterTable
ALTER TABLE "expiry_reminder_deliveries" ADD COLUMN     "firstAttemptAt" TIMESTAMP(3),
ADD COLUMN     "holdStartedAt" TIMESTAMP(3);
