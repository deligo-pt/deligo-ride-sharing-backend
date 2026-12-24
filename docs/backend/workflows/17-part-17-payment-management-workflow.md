# Part 17 — Payment Management Workflow

> **Superseded (native mobile flow):** the backend no longer creates Stripe Checkout Sessions and no
> longer reads `PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`. `POST /payments` creates a PaymentIntent
> that the app confirms with the Stripe SDK; each Customer has one Stripe customer
> (`customer_profiles.stripeCustomerId`). The text below about Checkout applies only to payments
> created before the change, whose sessions are still retrieved, expired and matched by webhooks.
> Current flow: [frontend guide](../../frontend/19-payment-management/README.md#1a-native-stripe-integration).

```mermaid
flowchart TD
  A[Customer creates Payment POST /payments] --> B{Existing Payment for Ride?}
  B -->|Yes, same idempotency key| B1[Return existing payment]
  B -->|Yes, different key/no key| B2[Return/resume existing payment]
  B -->|No| C[Validate customer, ride, amount, currency, method]
  C --> D[(Payment + fareReference + status history + payment.initiated)]
  D --> E{paymentType}
  E -->|IMMEDIATE| F[Gateway createPayment]
  E -->|AUTHORIZATION| G[Gateway authorizePayment]
  G --> H{Result}
  F --> H
  H -->|Requires action| I[REQUIRES_ACTION + hosted URL + session expiry]
  H -->|Authorized| J[AUTHORIZED + auth expiry + payment.authorized]
  H -->|Success| K[SUCCEEDED + payment.succeeded]
  H -->|Failed conclusive| L[FAILED + payment.failed]
  H -->|Timeout / ambiguous| M[PROCESSING expected state - reconcile before retry]
  I --> N[Customer confirms/resumes POST /payments/:id/confirm]
  N --> O[Gateway retrievePayment + webhook]
  O --> H
  J --> P[Part 13 completes Ride + Part 16 computes final fare]
  P --> Q[fare.final.calculated / ride.completed event]
  Q --> R{Payment found for Ride?}
  R -->|No| R1[No automatic charge - business flow owns collection timing]
  R -->|Authorized| S[Check auth expiry + compare final fare to authorized amount]
  S -->|Expired| T[EXPIRED - no capture - discrepancy/escalation]
  S -->|Final > authorized| U[Record CAPTURE_EXCEEDS_AUTHORIZATION discrepancy - no over-capture]
  S -->|Within authorized| V[Gateway capturePayment idempotently]
  V --> W[CAPTURED + payment.captured]
  V -->|Timeout| M
  V -->|Failed| X[Attempt FAILED - recover/retry safely]
  M --> Y[Webhook / reconciliation / payment-maintenance recovery]
  W --> Z[Webhook for refund / admin refund initiate]
  Z --> AA[PaymentRefund PENDING/PROCESSING/SUCCEEDED/FAILED/CANCELLED]
  AA --> AB[Derive Payment REFUND_PENDING / PARTIALLY_REFUNDED / REFUNDED]
  AB --> AC[payment.refund.requested / succeeded / failed]
```

## Stripe provider flow

```mermaid
flowchart TD
  A[Customer app creates PaymentMethod with Stripe SDK pk] --> B[POST /payment-methods provider STRIPE providerMethodId pm_...]
  B --> C[Stripe PaymentMethod.retrieve validation]
  C --> D[POST /payments rideId + paymentMethodId + paymentType]
  D --> E[Stripe customers.create + attach on first use]
  E --> F{paymentType}
  F -->|IMMEDIATE automatic capture| G[Stripe PaymentIntent create+confirm]
  F -->|AUTHORIZATION manual capture| H[Stripe PaymentIntent create+confirm requires_capture]
  D2[POST /payments rideId without paymentMethodId] --> I[Stripe Checkout Session payment mode]
  I --> J[REQUIRES_ACTION hostedPaymentUrl cs_...]
  J --> K[Customer pays on Stripe hosted page]
  K --> L[Stripe signed webhook /payments/stripe]
  G --> L
  H --> L
  L --> M[PaymentIntent succeeded -> SUCCEEDED or CAPTURED]
  L --> N[amount_capturable_updated -> AUTHORIZED]
  L --> O[payment_failed/canceled/processing/requires_action]
  M --> P[POST /payments/:id/confirm or GET /status]
  N --> Q[Ride completed + final fare event]
  Q --> R[Stripe capture amount_to_capture -> CAPTURED]
  M --> S[Admin refund -> Stripe Refund full/partial -> re_...]
  O --> T[FAILED/REQUIRES_ACTION/CANCELLED/EXPIRED handling]
```

### Stripe adapter details

1. **Saved methods:** Client creates `pm_...` using `STRIPE_PUBLISHABLE_KEY` (Stripe.js/mobile SDK);
   backend `POST /payment-methods` validates a card PaymentMethod with Stripe and stores only the
   reference + safe card metadata. First payment use attaches it to a Stripe Customer lazily
   (`customers.create` with idempotency key `stripe-customer:{pmId}` + `PaymentMethod.attach`) because
   Stripe requires Customer attachment for PaymentMethod reuse; later payments retrieve the attached
   Customer from Stripe. `DELETE /payment-methods/:id` detaches it.
2. **Immediate payment (`IMMEDIATE`):** Stripe PaymentIntent is created with `confirm=true`,
   `capture_method=automatic`, `amount` in minor units (EUR cents; zero-decimal currencies handled),
   lowercase currency, metadata `paymentReference/rideId/customerId`, `return_url`, and the round's
   idempotency key. `succeeded` → `SUCCEEDED`; `requires_action` → `REQUIRES_ACTION` with redirect
   URL/action; declines → sanitized `FAILED` failure code/message; network/API uncertainty →
   `PROCESSING` for reconciliation.
3. **Authorization (`AUTHORIZATION`):** `capture_method=manual`; Stripe `requires_capture` →
   `AUTHORIZED`. Capture after Ride completion calls `PaymentIntents.capture` with
   `amount_to_capture` equal to the final authoritative fare (never above authorized) and maps
   `succeeded` → `CAPTURED`.
4. **Hosted checkout (no saved method):** Creates a Stripe Checkout Session in `payment` mode with one
   line item for the authoritative fare, metadata, `client_reference_id=paymentReference`,
   `success_url=PAYMENT_RETURN_URL` and `cancel_url=PAYMENT_CANCEL_URL` (both receive
   `paymentReference`), and `expires_at` from `PAYMENT_SESSION_TTL_MINUTES`. Returns `REQUIRES_ACTION`
   with `hostedPaymentUrl`, `providerSessionId` (`cs_...`), expiry and `requiredAction=REDIRECT`.
   `confirm` retrieves the session/PaymentIntent; open sessions remain `REQUIRES_ACTION`; expired
   sessions become `EXPIRED`; paid completed sessions become `SUCCEEDED`; manual capture
   authorization arrives via `payment_intent.amount_capturable_updated`.
5. **Cancel/retrieve/reconcile:** `cancelPayment` cancels a PaymentIntent or expires an open Checkout
   Session. Retrieval/reconciliation loads the PaymentIntent (via PaymentIntent id, Checkout Session or
   charge reference when needed), lists its Refunds, and returns normalized status/amount/refund
   snapshots to the shared discrepancy engine.
6. **Refunds:** Stripe `Refund` create against `payment_intent`/`charge` with minor-unit amount,
   metadata (`paymentReference`, optional correlation/reason code), idempotency key, and status
   mapping (`succeeded`/`failed`/`canceled`/`pending`/`requires_action` → Part 17 refund statuses).
7. **Errors:** Card/connection/rate-limit/API/authentication/invalid-request/idempotency errors map to
   controlled gateway errors with retryability; ambiguous timeout/5xx stay `PROCESSING`. Raw Stripe
   messages are sanitized and no secret/key/header is logged or returned.

### Stripe webhook event normalization

| Stripe event | Normalized Part 17 event |
|---|---|
| `payment_intent.succeeded` automatic capture | `payment.succeeded` |
| `payment_intent.succeeded` manual capture | `payment.captured` |
| `payment_intent.amount_capturable_updated` | `payment.authorized` |
| `payment_intent.payment_failed` | `payment.failed` |
| `payment_intent.canceled` | `payment.cancelled` |
| `payment_intent.processing` | `payment.processing` |
| `payment_intent.requires_action` | `payment.requires_action` |
| `refund.created` / `refund.updated` / `refund.failed` | `refund.pending` / `refund.processing` / `refund.succeeded` / `refund.failed` / `refund.cancelled` from Refund status |
| `charge.refunded` | Refund status-derived `refund.*` |
| `charge.dispute.created` / `charge.dispute.closed` | `payment.disputed` |
| `checkout.session.completed` / `checkout.session.async_payment_succeeded` | `payment.succeeded` only when `payment_status=paid`; otherwise no state change |
| `checkout.session.async_payment_failed` / `checkout.session.expired` | `payment.failed` / `payment.expired` |

## Webhook path

1. `POST /api/v1/webhooks/payments/:provider` receives raw body (preserved by `express.json` verify hook).
2. Gateway verifies signature/HMAC and returns normalized event. Stripe verifies the raw body against
   the `stripe-signature` header with `STRIPE_WEBHOOK_SECRET`; mock uses its mock signature headers;
   invalid/missing signature → `401 PAYMENT_WEBHOOK_INVALID_SIGNATURE`, malformed JSON → `400`.
3. Event is deduplicated by `(provider, providerEventId)` and stored sanitized.
4. Payment or refund reference resolved; amount/currency/transition validated.
5. State change + history + outbox event occur atomically under a row lock; stale/out-of-order events are ignored safely.
6. Failed verified events are retried by `payment-maintenance` with bounded attempts.
7. Unsupported verified Stripe events are recorded as `FAILED`/`UNSUPPORTED_EVENT_TYPE` (HTTP 200)
   and never change payment state.

## Events published (ADR-004)

`payment.initiated`, `payment.authorized`, `payment.captured`, `payment.succeeded`, `payment.failed`,
`payment.cancelled`, `payment.refund.requested`, `payment.refund.succeeded`, `payment.refund.failed`,
`payment.disputed`.

## Prepaid-only rides

- A booked ride is paid before dispatch; `payment.authorized`/`captured`/`succeeded` start the search.
- A paid ride that ends without a trip is refunded or voided automatically, without maker-checker.
- Payment for an ended ride is refused: `409 PAYMENT_RIDE_NOT_PAYABLE`.

## Boundaries

- Ride lifecycle and status: Part 13 only.
- Final payable amount and currency: Part 16 only.
- Wallet balances/ledger: Part 18 only.
- Refund eligibility and cancellation policy: Part 21 (`refundId` + idempotency key contract).
- Provider credentials: Stripe secret/publishable/webhook keys come only from environment/secret
  storage; frontend uses only the publishable key. No raw card data is accepted or stored by the
  backend (existing sensitive-field guard remains enforced).
