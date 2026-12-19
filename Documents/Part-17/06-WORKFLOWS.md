# Part 17 — Workflows

See also [Workflow 17](../Workflow/17-part-17-payment-management-workflow.md).

## 1. Payment creation & initiation (`POST /payments`)

1. Resolve the Customer profile (`CustomerProfile.id`, ADR-001). Missing/inactive profile rejected.
2. Validate Ride ownership (`Ride.customerId = customerId`, not deleted) → otherwise hidden `404`.
3. Resolve authoritative amount/currency from Part 16 data on the Ride:
   - `RideFare` present → final payable amount (latest approved `FareAdjustment.adjustedAmount` if
     any; `fareReference = RideFare.id`).
   - Otherwise → Ride estimated fare (`fareReference = ride.fareQuoteId ?? null`).
   - A client-supplied `amount`/`currency` is validated against the authoritative values; mismatch
     is rejected (`PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_CURRENCY_MISMATCH`). Part 17 never recalculates.
4. Validate method: saved `paymentMethodId` must belong to the customer, be `ACTIVE`, and match the
   provider; unsupported methods (e.g. cash/wallet without an approved flow) are rejected.
5. Idempotency: scoped key `payment:create:{customerId}:{clientKey}` is unique. Replay with the same
   key and same Ride returns the existing payment (`200`, `Idempotent-Replay: true`); reuse with a
   different Ride/request returns `409 PAYMENT_IDEMPOTENCY_CONFLICT`. A second request without a key
   for a Ride that already has a Payment returns/resumes the existing record — never a duplicate.
6. In one transaction: create `Payment` (`paymentReference`, `PENDING`), attempt #1 (`INITIATED` /
   pending), status history (`PENDING → INITIATED`, `operationType CREATE`), outbox event
   `payment.initiated`.
7. Execute gateway operation outside the DB transaction:
   - `IMMEDIATE`: `createPayment`.
   - `AUTHORIZATION`: `authorizePayment`.
   - `CAPTURE`: requires an existing authorization reference; otherwise rejected.
8. Apply trusted result under a payment row lock: update attempt/transaction, payment status
   (`REQUIRES_ACTION` with hosted URL/expiry, `AUTHORIZED` with authorization expiry, `PROCESSING`,
   `SUCCEEDED`, or `FAILED` with classified failure), status history, and publish the matching event
   (`payment.authorized`, `payment.succeeded`, `payment.failed`).
9. Ambiguous gateway timeout → status stays `PROCESSING` (uncertain), request reference and
   idempotency key preserved; no automatic second charge.

## 2. Status transitions

Allowed transitions are explicit in `payment.constant.ts`; transitions are applied under
`SELECT ... FOR UPDATE` on the Payment row and re-validated against the current status. Terminal
verified states (`CAPTURED`, `SUCCEEDED`, `REFUNDED`) are never overwritten by delayed/earlier
events. Every change writes a `PaymentStatusHistory` row.

## 3. Confirm / resume (`POST /payments/:paymentId/confirm`)

- Owner only (hidden `404` for another customer).
- Calls the gateway `retrievePayment` when the payment is `REQUIRES_ACTION`, `INITIATED` or
  `PROCESSING`; applies a trusted valid transition; otherwise returns the existing session info
  (`hostedPaymentUrl`, `expiresAt`, `requiredAction`) for resume.
- Frontend success callbacks are never accepted as proof of payment.
- Expired auth sessions are not reused; expired sessions are only marked `EXPIRED` after verifying
  provider status. Historical session info remains in attempts.

## 4. Retry (`POST /payments/:paymentId/retry`)

- Owner only. Eligible when status is `EXPIRED`, or `FAILED` where the last attempt is classified
  retryable or a new `paymentMethodId` is supplied.
- Rejected for `PROCESSING`/`REQUIRES_ACTION` (resume/reconcile first), `AUTHORIZED`, `CAPTURED`,
  `SUCCEEDED`, `CANCELLED`, `REFUNDED`.
- Creates a new attempt with a new idempotency key (`payment:{paymentId}:attempt:{n}:retry` or a
  client-supplied scoped key), records `RETRY` history, and initiates a new gateway operation.
- Automatic retries in `payment-maintenance` reuse the same attempt and idempotency key with bounded
  exponential backoff; ambiguous `PROCESSING` attempts are reconciled, never retried blindly.

## 5. Authorization & capture (Part 16 integration)

- Authorization stores provider reference, `authorizedAt` and `authorizationExpiresAt`; an
  authorization is not treated as captured/paid.
- Part 17 subscribes to `fare.final.calculated` (and `ride.completed` as safeguard) via the outbox
  subscriber registry.
- For an existing `AUTHORIZED` payment of that Ride:
  1. Read authoritative final payable amount/currency from `RideFare` (latest approved adjustment).
  2. Validate currency; mismatch → discrepancy + reject.
  3. If authorization expired → `EXPIRED`, history reason `AUTHORIZATION_EXPIRED`, no capture.
  4. If final fare > authorized amount → do not capture; record `CAPTURE_EXCEEDS_AUTHORIZATION`
     reconciliation discrepancy and history with same status (escalation).
  5. Otherwise capture through gateway idempotently (`payment:{paymentId}:capture` key), under row
     lock: `AUTHORIZED → PROCESSING` claim, gateway call, on success `CAPTURED` + `paidAt` +
     `payment.captured`; on conclusive failure return to `AUTHORIZED` (attempt FAILED, recoverable);
     on timeout stay `PROCESSING` for reconciliation.
  6. Repeated `ride.completed` / `fare.final.calculated` events are idempotent: an already
     captured/succeeded payment is untouched and no second capture is requested.
- If no Payment exists for the Ride, Part 17 does not auto-create one (collection timing is a pending
  business decision); existing Customer-created Payments are processed.

## 6. Webhooks (`POST /webhooks/payments/:provider`)

1. Raw body preserved by `express.json` verify hook.
2. Gateway verifies signature/authenticity; invalid → `401`, event not trusted.
3. Payload validated; missing fields → `400`.
4. Deduplicate by `(provider, providerEventId)`: existing row → `200 duplicate: true`, no financial
   operation. Concurrent duplicates rely on the unique constraint (P2002 treated as duplicate).
5. Persist sanitized `PaymentWebhookEvent` (`signatureVerified=true`, `processingStatus=RECEIVED`).
6. Resolve Payment by `paymentReference` / provider transaction ref; resolve refund by
   `providerRefundId` / `refundId` for refund event types.
7. Validate amount/currency (create reconciliation discrepancy + event FAILED on mismatch).
8. Apply allowed transition under payment lock:
   - Out-of-order/stale earlier status → event `SKIPPED`, no payment change.
   - Same status → event `PROCESSED`, no-op (idempotent).
   - Valid transition → update payment/attempt/transaction, history, outbox event, event `PROCESSED`.
   - Invalid transition → event `FAILED`, reconciliation discrepancy recorded.
9. Refund events update `PaymentRefund` status, derive Payment refund status, history, and publish
   `payment.refund.succeeded` / `payment.refund.failed`.
10. Uncertain processing exceptions → event `FAILED` with backoff; verified failed events are
    reprocessed by the maintenance job with bounded attempts and idempotent state checks.

## 7. Saved payment methods

- Register: capability check → gateway reference validation (when supported) → ownership checked via
  current Customer → unique `(provider, providerMethodId)` → default handling (single default per
  customer, first method defaults) → never return token.
- List: customer's non-removed methods, default first.
- Remove: ownership → gateway deactivation when supported → local `REMOVED`, `isDefault=false` →
  preserve all historical payments/attempts → platform audit log entry.

## 8. Refunds (`admin:refund:initiate` / internal)

1. Validate original payment exists and is paid (`CAPTURED`/`SUCCEEDED`/`PARTIALLY_REFUNDED`/
   `REFUND_PENDING`), currency matches, amount > 0 and ≤ remaining refundable balance
   (`payment.amount − active/succeeded refunds`).
2. Idempotency: scoped key (`refund:part21:{refundId}` or `refund:payment:{paymentId}:{key}`);
   replay with same details returns existing refund (`200`, replayed), different details → `409`.
3. Concurrency: payment row locked during validation/creation; PENDING refund reserves balance.
4. Create `PaymentRefund` `PENDING`, derive Payment status (ADR-003), history, publish
   `payment.refund.requested`, record `AdminAuditLog` when initiated by an Admin.
5. Execute gateway `refundPayment` with capability/partial-refund checks:
   - `SUCCEEDED` → refund `SUCCEEDED`, Payment `PARTIALLY_REFUNDED`/`REFUNDED`,
     `payment.refund.succeeded`.
   - `PROCESSING`/timeout/unknown → refund `PROCESSING` (no `REQUIRES_REVIEW`), Payment
     `REFUND_PENDING`; no automatic second refund; reconciled by recovery job/webhook.
   - `FAILED` → refund `FAILED`, Payment returns to derived paid/partial status,
     `payment.refund.failed`.
6. ADR-003 mapping: Part 21 `PENDING` = no PaymentRefund yet; `PROCESSING` = Part 17
   `PENDING`/`PROCESSING`; `SUCCEEDED`/`FAILED`/`CANCELLED` mirror confirmed provider results;
   `REQUIRES_REVIEW` = Part 17 `PROCESSING` uncertainty reported to Part 21.

## 9. Reconciliation & background jobs (`payment-maintenance`)

- **Payment status recovery:** reconciles payments stuck in `INITIATED`/`PROCESSING`/expired
  `REQUIRES_ACTION`; creates `STUCK_PAYMENT` discrepancy when unresolved past threshold.
- **Payment retry:** claims retryable FAILED attempts due by `nextRetryAt` (`retryCount < max`),
  retries same operation/idempotency key; skips ambiguous processing states.
- **Refund recovery:** compares pending/processing refunds with provider snapshot; syncs trusted
  statuses; escalates `STUCK_REFUND`.
- **Webhook recovery:** reprocesses verified FAILED events with bounded attempts.
- **Payment reconciliation:** retrieves provider snapshot per payment; compares status, amount,
  currency, provider refs, duplicate charges and refunds; synchronizes only valid trusted
  transitions; records `PaymentReconciliationRecord` idempotently and resolves prior discrepancies
  when records match again.
- **Session expiration:** for expired `REQUIRES_ACTION` sessions, retrieves provider status before
  marking `EXPIRED`; provider-confirmed success is applied instead of expiring; historical attempt
  session fields are preserved.

All jobs are idempotent and safe for multiple workers through compare-and-set claims, row locks and
unique constraints.
