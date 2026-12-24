# Part 17 — Workflows

> **Superseded (native mobile flow):** the backend no longer creates Stripe Checkout Sessions and no
> longer reads `PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`. `POST /payments` creates a PaymentIntent
> that the app confirms with the Stripe SDK; each Customer has one Stripe customer
> (`customer_profiles.stripeCustomerId`). The text below about Checkout applies only to payments
> created before the change, whose sessions are still retrieved, expired and matched by webhooks.
> Current flow: [frontend guide](../../../frontend/19-payment-management/README.md#1a-native-stripe-integration).

See also [Workflow 17](../../workflows/17-part-17-payment-management-workflow.md).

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

## 1a. Stripe provider flows

The Stripe adapter implements the provider-independent gateway contract with Stripe PaymentIntents,
Checkout Sessions, saved PaymentMethods, Refunds and signed webhooks. All mutating Stripe calls use
the existing attempt/refund/order idempotency key; amounts are converted to Stripe minor units
(EUR cents, with zero-decimal currency support) and currency is sent lowercase to Stripe.

### Saved PaymentMethod flow (`POST /payment-methods` then `POST /payments`)

1. Frontend creates a PaymentMethod (`pm_...`) with the publishable key using Stripe.js / the
   mobile SDK; raw card data never reaches this backend.
2. `POST /payment-methods` with `provider: "STRIPE"` and `providerMethodId: "pm_..."` calls Stripe
   `PaymentMethod.retrieve`, checks it is a card, stores only the provider reference and safe card
   metadata (brand, last four, expiry) in `PaymentMethod`.
3. `POST /payments` with a Stripe saved method and `paymentType=IMMEDIATE`:
   - Backend retrieves the PaymentMethod's attached Stripe Customer if present; if not attached, it
     creates a Stripe Customer with metadata `deligoCustomerId` (idempotency key
     `stripe-customer:{pmId}`) and attaches the PaymentMethod (`stripe-attach:{pmId}`). Stripe
     requires this Customer attachment before the same PaymentMethod can be reused for another
     PaymentIntent. Then it creates and confirms the PaymentIntent with `capture_method=automatic`,
     `customer`, `payment_method`, metadata (`paymentReference`, `rideId`, `customerId`,
     `correlationId` optional) and `return_url`.
   - `succeeded` → payment `SUCCEEDED`; `requires_action` → `REQUIRES_ACTION` with next-action
     redirect URL and required action; card errors map to gateway failure metadata; uncertain
     network/API failures stay `PROCESSING` for reconciliation.
4. `POST /payments` with `paymentType=AUTHORIZATION` uses `capture_method=manual`; Stripe
   `requires_capture` maps to `AUTHORIZED`. `capturePayment` calls Stripe
   `PaymentIntents.capture` with `amount_to_capture` set to the authoritative final fare (never
   above the authorization) and mapping `succeeded` to `CAPTURED`.
5. `cancelPayment` cancels an attached PaymentIntent via Stripe or expires an open Checkout Session;
   `retrievePayment`/`reconcilePayment` retrieve the PaymentIntent (following a Checkout Session or
   charge reference when needed), list its Refunds, and return a normalized provider snapshot.
   Payment/reconciliation discrepancies (amount, currency, reference, duplicate charge, refunds)
   are detected by the shared service.
6. Retry creates a new attempt/idempotency key; retention of card details stays with Stripe, and
   removing a saved method calls Stripe `PaymentMethod.detach` (already-detached/missing references
   are treated as removed locally) before marking the local record `REMOVED`.

### Hosted Checkout Session flow (no saved method)

1. `POST /payments` with Stripe provider and no `paymentMethodId` creates a Checkout Session in
   `payment` mode with a single line item for the authoritative fare, metadata
   (`paymentReference`, `rideId`, `customerId`), `client_reference_id=paymentReference`,
   `success_url=PAYMENT_RETURN_URL` and `cancel_url=PAYMENT_CANCEL_URL` (both receive a
   `paymentReference` query parameter), and an expiry derived from `PAYMENT_SESSION_TTL_MINUTES`.
   For `AUTHORIZATION` the PaymentIntent uses manual capture. The Payment returns `REQUIRES_ACTION`
   with `session.hostedPaymentUrl` (Stripe Checkout URL), `providerSessionId` (`cs_...`) and expiry.
2. Customer opens the hosted URL and pays with a Stripe-supported method/card. Stripe sends signed
   webhooks to `POST /api/v1/webhooks/payments/stripe`; the Customer returns to the frontend return
   URL, which must call `POST /payments/:paymentId/confirm` and/or poll `/status`.
3. `confirm` retrieves the Checkout Session and associated PaymentIntent: open sessions stay
   `REQUIRES_ACTION`; completed paid sessions succeed; manual-capture authorization completes via
   `payment_intent.amount_capturable_updated` → `AUTHORIZED`; expired sessions map to `EXPIRED`.
4. `cancelPayment` expires an open Checkout Session and returns `CANCELLED`; retry creates a new
   session with a new idempotency key.
5. Refunds use Stripe `Refund` requests against the PaymentIntent (`payment_intent` or `charge`
   reference from the stored transaction ref) with full/partial amount support and the same
   idempotency/metadata/audit rules as the shared refund service.

### Stripe webhook event mapping

`StripeAdapter.verifyWebhook` constructs the event from the raw body and `stripe-signature` header
using `STRIPE_WEBHOOK_SECRET` (timestamp tolerance from Stripe SDK; invalid signature/payload are
rejected), then normalizes mapped events into the shared pipeline:

| Stripe event | Normalized event | Payment state |
|---|---|---|
| `payment_intent.succeeded` (`capture_method=automatic`) | `payment.succeeded` | `SUCCEEDED` |
| `payment_intent.succeeded` (`capture_method=manual`) | `payment.captured` | `CAPTURED` |
| `payment_intent.amount_capturable_updated` | `payment.authorized` | `AUTHORIZED` |
| `payment_intent.payment_failed` | `payment.failed` | `FAILED` |
| `payment_intent.canceled` | `payment.cancelled` | `CANCELLED` |
| `payment_intent.processing` | `payment.processing` | `PROCESSING` |
| `payment_intent.requires_action` | `payment.requires_action` | `REQUIRES_ACTION` |
| `refund.created` / `refund.updated` / `refund.failed` | `refund.pending` / `refund.processing` / `refund.succeeded` / `refund.failed` / `refund.cancelled` from Refund status | Derived `PaymentRefund` status and payment refund derivation |
| `charge.refunded` | Refund status-derived `refund.*` | Derived refund/payment state |
| `charge.dispute.created` / `charge.dispute.closed` | `payment.disputed` | `DISPUTED` (same-state events processed/skipped safely) |
| `checkout.session.completed` / `checkout.session.async_payment_succeeded` | `payment.succeeded` only when `payment_status=paid`; otherwise left unsupported without state change | `SUCCEEDED` when paid |
| `checkout.session.async_payment_failed` / `checkout.session.expired` | `payment.failed` / `payment.expired` | `FAILED` / `EXPIRED` |

Stripe `payment_intent.succeeded` is mapped to `payment.captured` only for manual-capture intents;
this aligns with the shared transitions and avoids leaving an authorized capture as `SUCCEEDED`.
All event IDs (`evt_...`) use the existing `(provider, providerEventId)` duplicate protection and
amount/currency/transaction-reference checks.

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
2. Gateway verifies signature/authenticity; invalid → `401`, event not trusted. Stripe uses the
   `stripe-signature` header and `STRIPE_WEBHOOK_SECRET`; mock uses the mock signature headers;
   capability-gated providers without webhook verification return `422`.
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

- Register: capability check → gateway reference validation (when supported; Stripe validates
  `pm_...` via `PaymentMethod.retrieve` and requires a card method) → ownership checked via current
  Customer → unique `(provider, providerMethodId)` → default handling (single default per customer,
  first method defaults) → never return token. Stripe PaymentMethods are attached to a Stripe
  Customer on first payment use so they can be reused.
- List: customer's non-removed methods, default first.
- Remove: ownership → gateway deactivation when supported (Stripe detaches the PaymentMethod) →
  local `REMOVED`, `isDefault=false` → preserve all historical payments/attempts → platform audit
  log entry.

## 8. Refunds (`admin:refund:initiate` / internal)

**Automatic ride refunds** (paid ride ended without a trip) come from Part 21 with a `refundId` and need
no approval; an authorized payment is voided, or captured for the cancellation fee only. See
[Part 21 workflows](../Part-21/05-WORKFLOWS.md). A ride that ended this way accepts no new
payment (`409 PAYMENT_RIDE_NOT_PAYABLE`).

**Admin refunds are maker-checker (`REFUND_APPROVAL`).** `POST /admin/payments/:id/refund` only
asks: it validates the payment, fixes the amount (an omitted amount becomes the remaining balance at
that moment) and creates an approval request (`202`). A second administrator with
`admin:refund:approve` (never the maker; step-up `HIGH_VALUE_REFUND_APPROVAL`) approves the exact
`payloadHash`. Approval re-checks that the payment still allows the amount (otherwise the request
is rejected as stale), then, in its own transaction, runs steps 1-4 below (the amount is reserved
as a `PENDING` refund). Step 5, the provider call, runs right after that transaction commits,
because an approval must not call an external service. If the process stops between the two, the
payment maintenance job (`refund-dispatch`) sends any `PENDING` refund without a `providerRefundId`
that is older than 5 minutes; the stored idempotency key makes the repeat safe. Part 21 reserves
the amount in its own transaction and sends it after the commit; other internal callers use
`refundPayment` (steps 1-5 in one call). One approval per payment may
be open at a time.

1. Validate original payment exists and is paid (`CAPTURED`/`SUCCEEDED`/`PARTIALLY_REFUNDED`/
   `REFUND_PENDING`), currency matches, amount > 0 and ≤ remaining refundable balance
   (`payment.amount − active/succeeded refunds`).
2. Idempotency: scoped key (`refund:part21:{refundId}` or `refund:payment:{paymentId}:{key}`);
   replay with same details returns existing refund (`200`, replayed), different details → `409`.
3. Concurrency: payment row locked during validation/creation; PENDING refund reserves balance.
4. Create `PaymentRefund` `PENDING`, derive Payment status (ADR-003), history, publish
   `payment.refund.requested`, record `AdminAuditLog` when initiated by an Admin.
5. Execute gateway `refundPayment` with capability/partial-refund checks (Stripe `Refund` created
   with `amount` in minor units, `payment_intent`/`charge`, metadata `paymentReference` and the
   refund idempotency key; status `succeeded`/`failed`/`canceled`/`pending`/`requires_action`
   maps to the Part 17 refund statuses):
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
