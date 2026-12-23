# Part 17 — What I Did

## Delivered

- **Audit & plan:** `../archive/Part-17/01-CODEBASE-AUDIT.md` (§26 report and Stripe addendum) and
  `../archive/Part-17/02-IMPLEMENTATION-PLAN.md` with the recorded decisions (provider adapter for Stripe + mocked /
  capability-gated RedUniq, evolved Payment aggregate, Part 17 gateway-refund boundary, deliverables).
- **Schema (`prisma/schema/payment.prisma` + migration):** evolved `Payment` (`Decimal(12,2)`,
  extended statuses, customer/ride/fare references, idempotency/provider refs) and added
  `PaymentAttempt`, `PaymentTransaction`, `PaymentMethod`, `PaymentRefund`, `PaymentWebhookEvent`,
  `PaymentStatusHistory`, `PaymentReconciliationRecord` with indexes/uniques/FKs.
- **Module (`src/modules/payment/`):**
  - `payment.constant.ts` — statuses, transition map, event names, config keys, sanitizers.
  - `payment.interface.ts`, `payment.validation.ts`, `payment.errors.ts`, `payment.observability.ts`.
  - `payment.events.ts` — outbox publishing with ADR-004 lowercase-dotted names.
  - `gateway/payment.gateway.ts`, `gateway/mock-payment.gateway.ts`, `gateway/stripe/stripe.adapter.ts`,
    `gateway/reduniq/reduniq.adapter.ts`, `gateway/payment.gateway.registry.ts`.
  - `payment.service.ts` — create/initiate/authorize/capture/confirm/retry/cancel/retrieve status,
    listing/details/status presentation, ownership/scoping, final-fare integration.
  - `payment-method.service.ts` — tokenized saved method register/list/remove.
  - `webhook.service.ts` — raw-body verification, dedupe, out-of-order safety, persistence, recovery.
  - `refund.service.ts` — gateway refund execution, partial refunds, idempotency, ADR-003 mapping.
  - `reconciliation.service.ts` — provider comparison, discrepancies, safe sync.
  - `payment.maintenance.service.ts` — recovery, retry, refund recovery, webhook recovery,
    reconciliation, session expiration.
  - `payment.controller.ts`, `payment.route.ts`, `admin-payment.route.ts`, `admin-payment.controller.ts`,
    `webhook.route.ts`, `webhook.controller.ts`.
- **Integration:** routes registered in `src/routes/index.ts`; raw body preserved in `src/app.ts`;
  `fare.final.calculated` and `ride.completed` subscribers registered; `payment-maintenance`
  queue/worker added to `src/worker.ts` and `src/server.ts`; env config in `src/config/env.ts` /
  `src/config/index.ts` and `.env.example`; admin permission codes verified in existing catalogue.
- **Stripe provider (added on branch `part-17-by-mesbah`):**
  - `stripe` SDK dependency; `StripeAdapter` registered as `STRIPE` with full gateway capabilities.
  - PaymentIntents with saved `pm_...` methods (automatic immediate charge or manual-capture
    authorization), lazy Stripe Customer attachment for reusable PaymentMethods, hosted Stripe
    Checkout Sessions when no saved method is supplied, cancel/expire, partial/full Refunds,
    PaymentIntent/Refund retrieval and reconciliation snapshots, PaymentMethod retrieve/tokenize/
    detach, minor-unit currency conversion including zero-decimal currencies, idempotency keys,
    and controlled Stripe error mapping with retryability classification.
  - Stripe webhook verification using raw body + `stripe-signature` + `STRIPE_WEBHOOK_SECRET`,
    with normalized mapping for payment_intent lifecycle, refunds, charge.refunded, disputes and
    paid checkout sessions.
  - Env config: `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`,
    `PAYMENT_RETURN_URL`, `PAYMENT_CANCEL_URL`; `.env.example` placeholders; production validation
    for missing keys/localhost URLs when Stripe is the default provider; local test-mode setup
    documented.
  - `scripts/test-stripe.ts` (`npm run test:stripe`, offline fake-client + real webhook signature
    tests, also included in `npm run test:safe`); the local-only test guard forces
    `PAYMENT_DEFAULT_PROVIDER=MOCK` and clears Stripe key variables so tests stay deterministic and
    offline regardless of local `.env`; single provider-aware Postman folder `17 - Part 17 Payment Management` (16 requests
    with `part17Provider=MOCK|STRIPE`, no duplicate folders/requests) with environment placeholders
    and verify coverage; real Stripe test-mode smoke verification performed locally.

- **Docs:** Part 17 docs `01`–`12`, workflow `17-part-17-payment-management-workflow.md`, Postman
  folder/guide and frontend implementation guide section, including Stripe setup/keys/webhooks,
  saved-method and hosted Checkout flows, event mapping, testing and frontend integration.
- **Tests:** `scripts/test-part17-payments.ts`, `scripts/test-stripe.ts`,
  `scripts/verify-part17-postman.ts`, `scripts/run-part17-postman.ts` and `package.json` scripts; the
  deterministic suites use local isolated infrastructure plus `MockPaymentGateway` / injected fake
  Stripe client (no real provider calls in automated tests).

## Reconciliation decisions & boundaries

- Existing checkout/RedUniq/saved-card flow described in the spec was absent; implemented the
  provider-independent layer with a capability-gated RedUniq adapter instead of inventing endpoints.
- Part 16 remains the sole fare authority; Part 17 reads `RideFare`/events and never recalculates.
- Ride status and wallet balances are never written by Part 17.
- Refund eligibility/approval remains Part 21; Part 17 executes gateway refunds with `refundId` +
  idempotency contract and has no `REQUIRES_REVIEW` status.
- Business decisions still pending (§27) are documented in the audit report §3.
