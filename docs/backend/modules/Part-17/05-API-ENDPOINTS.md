# Part 17 — API Endpoints

> **Superseded (native mobile flow):** the backend no longer creates Stripe Checkout Sessions and no
> longer reads `PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`. `POST /payments` creates a PaymentIntent
> that the app confirms with the Stripe SDK; each Customer has one Stripe customer
> (`customer_profiles.stripeCustomerId`). The text below about Checkout applies only to payments
> created before the change, whose sessions are still retrieved, expired and matched by webhooks.
> Current flow: [frontend guide](../../../frontend/19-payment-management/README.md#1a-native-stripe-integration).

Base path: `/api/v1`. Responses use the `ApiResponse` envelope (`success`, `statusCode`, `message`,
`meta?`, `data?`). All errors branch on HTTP status + `code`.

## Customer APIs (`CUSTOMER`)

| Method | Endpoint | Purpose | Notes |
|---|---|---|---|
| `POST` | `/payments` | Create or initiate a payment | Body: `rideId`, optional `paymentMethodId`, `method`, `paymentType`, `amount`, `currency`, `idempotencyKey`; header `Idempotency-Key` also accepted. Returns `201` new or `200` replay/resume (`Idempotent-Replay: true`). |
| `GET` | `/payments` | Customer payment history | Query `page`, `limit`, optional `status`, `rideId`; owner only. |
| `GET` | `/payments/:paymentId` | Payment details | Owner only; other roles use scoped read rules; never exposes saved tokens or Stripe provider IDs beyond attempt/transaction references already scoped for the owner. |
| `POST` | `/payments/:paymentId/confirm` | Confirm or resume payment where supported | Retrieves trusted gateway status; for Stripe it retrieves the PaymentIntent or Checkout Session; for `REQUIRES_ACTION` returns hosted session resume info; never trusts a frontend success flag. |
| `POST` | `/payments/:paymentId/retry` | Retry an eligible failed payment | Optional `paymentMethodId`; creates a new attempt with a new idempotency key; rejects ambiguous/processing or non-retryable requests. |
| `GET` | `/payments/:paymentId/status` | Get payment status | Read-only internal status. |
| `GET` | `/payment-methods` | List saved payment methods | Active/non-removed methods for the customer; `providerMethodId` never returned. |
| `POST` | `/payment-methods` | Register a tokenized payment method | Body: `providerMethodId`, `type`, `brand?`, `lastFourDigits?`, `expiryMonth?`, `expiryYear?`, `isDefault?`. Rejects raw card fields. For Stripe, `providerMethodId` is a `pm_...` created client-side with the publishable key; the backend validates it with Stripe `PaymentMethod.retrieve`. |
| `DELETE` | `/payment-methods/:methodId` | Remove a saved payment method | Owner only; deactivates provider token if supported (Stripe detaches the `pm_...` from its Customer, treating already-detached as removed), marks local status `REMOVED`, preserves history, records audit log. |

Rate limiting: payment operations use dedicated per-user limits (see `paymentRateLimiter`).

### Stripe provider notes

- `POST /payments` with `provider=STRIPE` (default when configured) and a saved `paymentMethodId`
  confirms a Stripe PaymentIntent server-side. `IMMEDIATE` produces `SUCCEEDED` on test cards;
  `AUTHORIZATION` uses manual capture and produces `AUTHORIZED`; capture happens on Ride completion
  and produces `CAPTURED`. A 3-D Secure/redirect card can produce `REQUIRES_ACTION` with
  `payment.session.hostedPaymentUrl`; finish authentication and call `/confirm`.
- `POST /payments` without a saved method with Stripe creates a hosted Stripe Checkout Session and
  returns `201` with payment status `REQUIRES_ACTION`, `payment.session.hostedPaymentUrl` (Stripe
  Checkout URL), `providerSessionId` (`cs_...`) and expiry. The client opens the URL; after the
  redirect back to `PAYMENT_RETURN_URL` (or `PAYMENT_CANCEL_URL` on cancel) it calls
  `POST /payments/:paymentId/confirm` and/or polls `/status`. Return URLs are backend env settings
  and receive a `paymentReference` query parameter.
- Card declines during creation are recorded on the Payment as status `FAILED` with sanitized
  `failureCode`/`failureMessage` (for example `CARD_DECLINED`); creation still returns the payment
  payload. Retry with a new saved method (or an eligible retryable failure) uses `/retry`.
- Refunds use Stripe `Refund` objects; full and partial refunds are supported with the same
  `idempotency-key` contract and `providerRefundId` (`re_...`) recorded on `PaymentRefund`.
- Provider keys and webhook secrets are never returned by APIs or included in logs/audit metadata.

## Gateway Webhook API

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/webhooks/payments/:provider` | Receive payment gateway webhooks |

- Unauthenticated route authenticated by provider signature over the raw request body. Use
  `:provider=stripe` for Stripe (verifies `stripe-signature` with `STRIPE_WEBHOOK_SECRET`), `mock`
  for the local mock signature, or another registered provider key.
- Invalid signature → `401 PAYMENT_WEBHOOK_INVALID_SIGNATURE`.
- Malformed JSON/shape → `400 PAYMENT_WEBHOOK_INVALID_PAYLOAD`.
- Verified events return `200` with `{ received: true, duplicate, processingStatus, eventId }`.
- Duplicate `(provider, providerEventId)` returns `200` with `duplicate: true` and performs no
  financial operation.
- Stripe event types are normalized into the payment lifecycle (`payment.succeeded`,
  `payment.captured`, `payment.authorized`, `payment.failed`, `payment.processing`,
  `payment.requires_action`, `payment.cancelled`, `payment.disputed`, `refund.*`) before the shared
  validation/deduplication/state-transition pipeline runs.

## Admin APIs (`ADMIN` / `SUPER_ADMIN` with explicit permissions)

| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| `GET` | `/admin/payments` | `admin:payment:view` | Search platform payments (`page`, `limit`, `status`, `rideId`, `customerId`, `paymentReference`, `provider`, `from`, `to`). |
| `GET` | `/admin/payments/:paymentId` | `admin:payment:view` | View payment details incl. attempts/transactions/refunds. |
| `GET` | `/admin/payments/:paymentId/history` | `admin:payment:view` | View status history. |
| `POST` | `/admin/payments/:paymentId/refund` | `admin:refund:initiate` (+ step-up) | **Request** an admin refund (maker-checker `REFUND_APPROVAL`). Answers `202` with `{approvalId, status, expiresAt, payloadHash}`; nothing is reserved or sent to the provider until a second administrator holding `admin:refund:approve` approves it at `POST /admin/approvals/:approvalId/approve` (step-up `HIGH_VALUE_REFUND_APPROVAL`, body `expectedPayloadHash`). Body: `amount?`, `currency?`, `reasonCode?`, `reason` (audit reason), optional `refundId` (Part 21). An `Idempotency-Key` header (or body `idempotencyKey`) is required; a repeat returns the same approval (`Idempotent-Replay: true`). |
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
