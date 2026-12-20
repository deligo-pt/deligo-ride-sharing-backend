-- Part 17 audit P1-4: indexes for webhook/reconciliation lookups by provider identifiers alone.
-- The existing composite uniques lead with "provider", so they cannot serve these queries.

-- CreateIndex
CREATE INDEX "payment_attempts_providerTransactionId_idx" ON "payment_attempts"("providerTransactionId");

-- CreateIndex
CREATE INDEX "payment_attempts_providerSessionId_idx" ON "payment_attempts"("providerSessionId");

-- CreateIndex
CREATE INDEX "payment_refunds_providerRefundId_idx" ON "payment_refunds"("providerRefundId");

-- CreateIndex
CREATE INDEX "payment_transactions_providerReference_idx" ON "payment_transactions"("providerReference");

-- CreateIndex
CREATE INDEX "payments_providerIntentId_idx" ON "payments"("providerIntentId");
