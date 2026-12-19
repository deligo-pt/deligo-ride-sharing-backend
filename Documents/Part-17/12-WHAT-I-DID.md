# Part 17 — What I Did

## Delivered

- **Audit & plan:** `01-CODEBASE-AUDIT.md` (§26 report) and `02-IMPLEMENTATION-PLAN.md` with the four
  recorded decisions (provider adapter + mocked/capability-gated RedUniq, evolved Payment aggregate,
  Part 17 gateway-refund boundary, deliverables).
- **Schema (`prisma/schema/payment.prisma` + migration):** evolved `Payment` (`Decimal(12,2)`,
  extended statuses, customer/ride/fare references, idempotency/provider refs) and added
  `PaymentAttempt`, `PaymentTransaction`, `PaymentMethod`, `PaymentRefund`, `PaymentWebhookEvent`,
  `PaymentStatusHistory`, `PaymentReconciliationRecord` with indexes/uniques/FKs.
- **Module (`src/modules/payment/`):**
  - `payment.constant.ts` — statuses, transition map, event names, config keys, sanitizers.
  - `payment.interface.ts`, `payment.validation.ts`, `payment.errors.ts`, `payment.observability.ts`.
  - `payment.events.ts` — outbox publishing with ADR-004 lowercase-dotted names.
  - `gateway/payment.gateway.ts`, `gateway/mock-payment.gateway.ts`, `gateway/reduniq/reduniq.adapter.ts`,
    `gateway/payment.gateway.registry.ts`.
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
- **Docs:** Part 17 docs `01`–`12`, workflow `17-part-17-payment-management-workflow.md`, Postman
  folder/guide and frontend implementation guide section.
- **Tests:** `scripts/test-part17-payments.ts`, `scripts/verify-part17-postman.ts`,
  `scripts/run-part17-postman.ts` and `package.json` scripts; all use local isolated infrastructure
  and `MockPaymentGateway`.

## Reconciliation decisions & boundaries

- Existing checkout/RedUniq/saved-card flow described in the spec was absent; implemented the
  provider-independent layer with a capability-gated RedUniq adapter instead of inventing endpoints.
- Part 16 remains the sole fare authority; Part 17 reads `RideFare`/events and never recalculates.
- Ride status and wallet balances are never written by Part 17.
- Refund eligibility/approval remains Part 21; Part 17 executes gateway refunds with `refundId` +
  idempotency contract and has no `REQUIRES_REVIEW` status.
- Business decisions still pending (§27) are documented in the audit report §3.
