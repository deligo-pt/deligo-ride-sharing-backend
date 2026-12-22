# 08 - Validation

Zod schemas live in `src/modules/wallet/wallet.validation.ts` and reuse `amountField`,
`currencyField` and `idempotencyKeyField` from Part 17. Schema failures return 422
`VALIDATION_ERROR`.

- Top-up body `{ amount, currency?, paymentMethodId? }`, strict. Amount is a positive decimal with at
  most two places; currency must be `EUR`; `Idempotency-Key` header is required.
- Payment body `{ rideId, walletAmount?, paymentMethodId? }`, strict.
- Adjustment body `{ adjustmentType: CREDIT|DEBIT, amount, currency?, reason (3-500), evidenceReference?, originalTransactionId?, idempotencyKey? }`, strict.
- Status body `{ status, reason (3-500) }`, strict.
- Lists: `page >= 1`, `limit 1-100`, enum filters, `from <= to`.
