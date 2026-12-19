# Part 17 — API Endpoints

Base path: `/api/v1`. Responses use the `ApiResponse` envelope (`success`, `statusCode`, `message`,
`meta?`, `data?`). All errors branch on HTTP status + `code`.

## Customer APIs (`CUSTOMER`)

| Method | Endpoint | Purpose | Notes |
|---|---|---|---|
| `POST` | `/payments` | Create or initiate a payment | Body: `rideId`, optional `paymentMethodId`, `method`, `paymentType`, `amount`, `currency`, `idempotencyKey`; header `Idempotency-Key` also accepted. Returns `201` new or `200` replay/resume (`Idempotent-Replay: true`). |
| `GET` | `/payments` | Customer payment history | Query `page`, `limit`, optional `status`, `rideId`; owner only. |
| `GET` | `/payments/:paymentId` | Payment details | Owner only; other roles use scoped read rules; never exposes saved tokens. |
| `POST` | `/payments/:paymentId/confirm` | Confirm or resume payment where supported | Retrieves trusted gateway status; for `REQUIRES_ACTION` returns hosted session resume info; never trusts a frontend success flag. |
| `POST` | `/payments/:paymentId/retry` | Retry an eligible failed payment | Optional `paymentMethodId`; creates a new attempt with a new idempotency key; rejects ambiguous/processing or non-retryable requests. |
| `GET` | `/payments/:paymentId/status` | Get payment status | Read-only internal status. |
| `GET` | `/payment-methods` | List saved payment methods | Active/non-removed methods for the customer; `providerMethodId` never returned. |
| `POST` | `/payment-methods` | Register a tokenized payment method | Body: `provider?`, `providerMethodId`, `type`, `brand?`, `lastFourDigits?`, `expiryMonth?`, `expiryYear?`, `isDefault?`. Rejects raw card fields. |
| `DELETE` | `/payment-methods/:methodId` | Remove a saved payment method | Owner only; deactivates provider token if supported, marks local status `REMOVED`, preserves history, records audit log. |

Rate limiting: payment operations use dedicated per-user limits (see `paymentRateLimiter`).

## Gateway Webhook API

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/webhooks/payments/:provider` | Receive payment gateway webhooks |

- Unauthenticated route authenticated by provider signature over the raw request body.
- Invalid signature → `401 PAYMENT_WEBHOOK_INVALID_SIGNATURE`.
- Malformed JSON/shape → `400 PAYMENT_WEBHOOK_INVALID_PAYLOAD`.
- Verified events return `200` with `{ received: true, duplicate, processingStatus, eventId }`.
- Duplicate `(provider, providerEventId)` returns `200` with `duplicate: true` and performs no
  financial operation.

## Admin APIs (`ADMIN` / `SUPER_ADMIN` with explicit permissions)

| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| `GET` | `/admin/payments` | `admin:payment:view` | Search platform payments (`page`, `limit`, `status`, `rideId`, `customerId`, `paymentReference`, `provider`, `from`, `to`). |
| `GET` | `/admin/payments/:paymentId` | `admin:payment:view` | View payment details incl. attempts/transactions/refunds. |
| `GET` | `/admin/payments/:paymentId/history` | `admin:payment:view` | View status history. |
| `POST` | `/admin/payments/:paymentId/refund` | `admin:refund:initiate` (+ step-up) | Initiate an authorized gateway refund. Body: `amount?`, `currency?`, `reasonCode?`, `reason` (audit reason), optional `refundId` (Part 21), `idempotencyKey` / `Idempotency-Key` header. |
| `GET` | `/admin/payments/reconciliation` | `admin:payment-reconciliation:view` | View reconciliation records (`page`, `limit`, `paymentId`, `status`, `discrepancyType`). |
| `GET` | `/admin/payments/discrepancies` | `admin:payment-reconciliation:view` | View unresolved discrepancies (`DISCREPANCY`/`ESCALATED`). |

Route ordering registers `/admin/payments/reconciliation` and `/admin/payments/discrepancies` before
`/admin/payments/:paymentId`.

## Internal service operations (not publicly exposed)

`createPayment`, `initiatePayment`, `authorizePayment`, `capturePayment`, `retrievePaymentStatus`,
`cancelPayment`, `refundPayment`, `verifyWebhook`, `processWebhookEvent`, `retryPayment`,
`reconcilePayment`, `publishPaymentEvents` (exported from `PaymentService` / `PaymentRefundService` /
`PaymentWebhookService` / `PaymentReconciliationService`). All require authenticated callers or trusted
in-process event/job context when invoked through the API/jobs; none are mounted as unauthenticated
public routes.
