# Part 17 — Error Codes

All errors use the existing response shape: `{ success: false, statusCode, message, code, errorSources }`.
Branch on HTTP status + `code`.

## Payment creation & lifecycle

| Code | Status | Meaning |
|---|---|---|
| `PAYMENT_CUSTOMER_INVALID` | 403 | Authenticated account has no active Customer profile |
| `PAYMENT_RIDE_NOT_FOUND` | 404 | Ride missing/deleted/not owned by Customer (hidden existence) |
| `PAYMENT_AMOUNT_INVALID` | 400 | Amount is non-positive, malformed or over max |
| `PAYMENT_AMOUNT_MISMATCH` | 400 | Supplied amount differs from authoritative Part 16 amount |
| `PAYMENT_CURRENCY_MISMATCH` | 400 | Supplied currency differs from authoritative currency |
| `PAYMENT_CURRENCY_UNSUPPORTED` | 400 | Currency not supported by payment configuration |
| `PAYMENT_METHOD_UNSUPPORTED` | 422 | Payment method (e.g. cash/wallet flow) not enabled |
| `PAYMENT_RIDE_NOT_PAYABLE` | 409 | The ride is `CANCELLED`, `NO_DRIVER_FOUND` or `EXPIRED` |
| `PAYMENT_METHOD_INVALID` | 400 | Invalid provider reference/method details |
| `PAYMENT_METHOD_NOT_FOUND` | 404 | Saved payment method missing or belongs to another Customer |
| `PAYMENT_METHOD_INACTIVE` | 409 | Saved payment method is not active |
| `PAYMENT_METHOD_ALREADY_REGISTERED` | 409 | Provider method already registered |
| `PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN` | 400 | Request contains raw card fields (card number/CVV/etc.) |
| `PAYMENT_NOT_FOUND` | 404 | Payment missing or hidden from the caller |
| `PAYMENT_ACCESS_DENIED` | 403 | Caller role/ownership does not permit the operation |
| `PAYMENT_IDEMPOTENCY_CONFLICT` | 409 | Idempotency key reused for a different payment request |
| `PAYMENT_INVALID_TRANSITION` | 409 | Requested payment status transition is not allowed |
| `PAYMENT_NOT_RETRYABLE` | 409 | Payment state/failure is not eligible for retry |
| `PAYMENT_ALREADY_PAID` | 409 | Payment is already captured/succeeded |
| `PAYMENT_AUTHORIZATION_REQUIRED` | 409 | Capture requested without a valid authorization |
| `PAYMENT_AUTHORIZATION_EXPIRED` | 409 | Authorization expired; capture refused |
| `PAYMENT_CAPTURE_EXCEEDS_AUTHORIZATION` | 409 | Final fare exceeds authorized amount; escalation required |
| `PAYMENT_FARE_NOT_AVAILABLE` | 409 | Authoritative Part 16 fare/amount is missing |
| `PAYMENT_SESSION_EXPIRED` | 409 | Payment session expired and cannot be resumed |
| `PAYMENT_PROCESSING_UNCERTAIN` | 409 | Previous operation result is uncertain; reconcile before retry |

## Gateway & capability

| Code | Status | Meaning |
|---|---|---|
| `PAYMENT_CAPABILITY_UNSUPPORTED` | 422 | Selected gateway/provider does not support the operation |
| `PAYMENT_GATEWAY_UNAVAILABLE` | 202/state | Gateway unavailable/temporary failure recorded on payment |
| `PAYMENT_GATEWAY_INVALID_RESPONSE` | 502 | Provider returned malformed response |
| `PAYMENT_PROVIDER_UNKNOWN` | 400 | Unknown provider key |

Gateway failures during initiation are recorded on the payment (`FAILED` with failure code or
`PROCESSING` for ambiguous timeout) and returned in the payment payload; configuration/capability
errors throw the controlled codes above.

### Stripe gateway error mapping

Stripe SDK errors are converted to controlled gateway errors before they reach the payment state
machine; raw provider secrets/headers never enter a response or log.

| Stripe condition | Gateway error code | Retryable | Payment result |
|---|---|---|---|
| Card error (`card_declined`, `incorrect_cvc`, `expired_card`, etc.) | Uppercase Stripe code (for example `CARD_DECLINED`) with `providerCode`; `decline_code` retained | `true` only for `processing_error` / `try_again_later` | `FAILED` with sanitized `failureCode`/`failureMessage` (unless the method supports retry with a new method) |
| Connection/timeout error | `TIMEOUT` | `false` (ambiguous) | `PROCESSING`; reconciled before any retry |
| Stripe API 5xx | `PROCESSING_UNCERTAIN` | `false` (ambiguous) | `PROCESSING`; reconciled before any retry |
| Rate limit | `PROVIDER_RATE_LIMITED` | `true` | Attempt `FAILED` with automatic retry eligibility and backoff |
| Authentication/permission error or missing key | `PROVIDER_UNAVAILABLE` (generic message) | `false` | Controlled failure; missing configuration is not exposed |
| Invalid request / bad amount or missing reference | `INVALID_REQUEST` | `false` | Controlled failure recorded on attempt |
| Idempotency conflict | `IDEMPOTENCY_ERROR` | `false` | Controlled failure recorded on attempt |

Stripe webhook verification uses `STRIPE_WEBHOOK_SECRET`; missing signature/wrong signature returns
`401 PAYMENT_WEBHOOK_INVALID_SIGNATURE`, malformed JSON returns `400 PAYMENT_WEBHOOK_INVALID_PAYLOAD`.
If webhook verification is not configured, `422 PAYMENT_WEBHOOK_UNSUPPORTED` is returned. Unsupported
Stripe event types that pass signature verification are stored and marked `FAILED` with
`UNSUPPORTED_EVENT_TYPE` (HTTP `200`), never changing a payment state. Checkout Session
`payment_status=paid` completion maps to success; unpaid/manual-capture completion does not mark a
payment paid (authorization arrives through `payment_intent.amount_capturable_updated`).

## Refunds

| Code | Status | Meaning |
|---|---|---|
| `PAYMENT_REFUND_NOT_FOUND` | 404 | Refund record not found |
| `PAYMENT_REFUND_AMOUNT_INVALID` | 400 | Refund amount non-positive/malformed |
| `PAYMENT_REFUND_EXCEEDS_REFUNDABLE` | 409 | Refund exceeds remaining refundable balance |
| `PAYMENT_REFUND_NOT_ALLOWED` | 409 | Original payment not in a refundable state |
| `PAYMENT_REFUND_IDEMPOTENCY_CONFLICT` | 409 | Idempotency key reused with different refund details |
| `PAYMENT_REFUND_IDEMPOTENCY_KEY_REQUIRED` | 400 | Admin refund sent without an `Idempotency-Key` |
| `ADMIN_APPROVAL_ALREADY_PENDING` | 409 | A refund request for this payment is already awaiting approval |
| `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN` | 403 | The requester tried to approve their own refund |
| `ADMIN_APPROVAL_PAYLOAD_CHANGED` | 409 | `expectedPayloadHash` is not the one requested |
| `ADMIN_APPROVAL_STALE` | 409 | At approval the payment no longer allows the amount; ask again |
| `ADMIN_APPROVER_UNAVAILABLE` | 409 | No other administrator holds `admin:refund:approve` |
| `PAYMENT_REFUND_CAPABILITY_UNSUPPORTED` | 422 | Provider cannot refund or partial refunds |

## Webhooks

| Code | Status | Meaning |
|---|---|---|
| `PAYMENT_WEBHOOK_UNKNOWN_PROVIDER` | 404 | No gateway adapter for `:provider` |
| `PAYMENT_WEBHOOK_INVALID_SIGNATURE` | 401 | Signature/authenticity verification failed |
| `PAYMENT_WEBHOOK_INVALID_PAYLOAD` | 400 | Malformed/unsafe webhook payload |
| `PAYMENT_WEBHOOK_UNSUPPORTED` | 422 | Provider does not support verified webhooks |

Verified but unprocessable events (unknown payment, amount/currency mismatch, invalid transition)
return `200` with `processingStatus: "FAILED"` and are stored/retried safely; no status is changed.

## Admin/reconciliation

| Code | Status | Meaning |
|---|---|---|
| `PAYMENT_RECONCILIATION_NOT_FOUND` | 404 | Reconciliation record not found |
| `PAYMENT_RECONCILIATION_INVALID` | 400 | Invalid reconciliation request/filter |
