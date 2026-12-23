# Part 17 — Payment Management Implementation Plan

Finalized plan mapped to the Part 17 specification (§1–§32) and the recorded decisions below.

## 0. Recorded decisions (confirmed before implementation)

| # | Decision | Choice |
|---|---|---|
| D1 | Gateway / providers | Provider-independent `PaymentGateway` interface + `MockPaymentGateway` for tests + `StripeAdapter` implementation (PaymentIntents, Checkout Sessions, refunds, signed webhooks, reconciliation) + capability-gated `RedUniqAdapter` returning `CAPABILITY_UNSUPPORTED` for unverified auth/capture/refund/saved-card operations until official docs/credentials exist. Stripe is selectable as `PAYMENT_DEFAULT_PROVIDER=STRIPE` and uses test-mode or live keys from environment variables only. |
| D2 | Data model | Evolve existing `Payment` (`Float` → `Decimal`, extend statuses) as the coordination aggregate; add 7 new models in `prisma/schema/payment.prisma`. |
| D3 | Refund boundary | Part 17 executes gateway refunds (`PaymentRefund` + admin `admin:refund:initiate` endpoint); refund eligibility/approval stays a Part 21 contract (`refundId` + idempotency key, ADR-003). |
| D4 | Deliverables | Write the Phase 0 audit report and this plan plus Part 17 docs/workflow, Postman collection folder, frontend guide and tests. |

## 1. Section-to-implementation map

| Spec | Deliverable |
|---|---|
| §1 Objectives / existing infrastructure audit | `docs/backend/archive/Part-17/01-CODEBASE-AUDIT.md`; reuse Part 16/13 events/outbox, existing `Payment`, Part 18 wallet untouched. |
| §2 Boundaries | `payment.service.ts` never mutates `Ride.status`; fare comes from Part 16 only; wallet balances untouched. |
| §3 Roles | `protect()` / ownership resolvers / operator scope / admin permissions on every route. |
| §4 Architecture | `src/modules/payment/` with Service, Gateway adapter, Method service, Webhook handler, Refund service, Reconciliation service, Event publisher. |
| §5 Methods / credential security | `PaymentMethod` provider references only; never return/log tokens; reject raw card data. |
| §6 Lifecycle | `PaymentStatus` model, explicit transition validation, `PaymentStatusHistory`, Payment vs PaymentAttempt separation. |
| §7 Intent & session | `Payment.paymentReference`/`idempotencyKey`/provider refs; `PaymentAttempt` session URL/expiry/required action. |
| §8 Authorization | `authorizePayment` gateway operation, auth refs/expiry, no capture against expired auth. |
| §9 Capture | `capturePayment`, idempotent, final fare from Part 16, exceeds-auth escalation without over-capture. |
| §10 Authentication & actions | Hosted URL + `REQUIRES_ACTION`, confirm/resume endpoint, no trust in frontend callback. |
| §11 Saved methods | `payment-method.service.ts` register/list/remove with ownership + capability checks. |
| §12 Gateway | `PaymentGateway` contract, `StripeAdapter`, `MockPaymentGateway`, capability-gated `RedUniqAdapter`, env-based non-secret configuration. |
| §13 Webhooks | Raw-body preservation, signature verification, `(provider, providerEventId)` dedupe, out-of-order safety, persistence, recovery. |
| §14 Refunds | `refund.service.ts`, `PaymentRefund` statuses, ADR-003 mapping, partial refunds within refundable balance, no `REQUIRES_REVIEW`. |
| §15 Retries | Error classification, bounded retries/backoff, stable idempotency keys, ambiguous results reconciled before retry. |
| §16 Data model | `prisma/schema/payment.prisma` + migration (Decimal money, unique refs, indexes, FKs, derived refund statuses). |
| §17 Endpoints | `/payments`, `/payment-methods`, `/webhooks/payments/:provider`, `/admin/payments[...]`; internal operations as service methods. |
| §18 History & audit | `PaymentStatusHistory` rows for every important action; `AdminAuditLog` for admin actions; redacted metadata. |
| §19 Reconciliation | `reconciliation.service.ts` + `PaymentReconciliationRecord`, amount/currency/ref/status comparison, discrepancy preservation. |
| §20 Integration | Subscribe `fare.final.calculated` / `ride.completed`; publish ADR-004 events through `enqueueOutboxEvent`. |
| §21 Security | Ownership, operator scope, RBAC, rate limiting, redaction, sanitized responses/errors. |
| §22 Reliability | Stable idempotency scopes, row-locked atomic transitions, outbox reuse, timeout → uncertain then reconcile. |
| §23 Background jobs | `payment.maintenance.service.ts` + `payment-maintenance` queue/worker (recovery, retry, refund, webhook, reconciliation, session expiry). |
| §24 Monitoring | `payment.observability.ts` metrics + admin reconciliation/discrepancy views. |
| §25 Testing | `scripts/test-part17-payments.ts`, `scripts/test-stripe.ts`, single provider-aware Postman folder (`part17Provider=MOCK|STRIPE`), verify/run scripts; local throwaway DB/Redis, mocked gateway for deterministic suite and injected fake Stripe client for adapter tests. |
| §26 Audit | Phase 0 report (`01-CODEBASE-AUDIT.md`). |
| §27 Decisions | Captured above and in `01-CODEBASE-AUDIT.md` §3. |
| §28 Phases | Execution order in §2 below. |
| §29–§32 DoD / principles / ADRs | Verified by tests and `10-WHAT-I-DID.md`. |

## 2. Phase execution order (§28)

1. **Phase 0 — Audit (read-only):** complete (`01-CODEBASE-AUDIT.md`).
2. **Phase 1 — Foundation:** schema + migration, payment constants/interfaces/validation/errors/events, env config, status transitions, idempotency helpers.
3. **Phase 2 — Gateway:** interface, mock, Stripe adapter, capability-gated RedUniq adapter, registry.
4. **Phase 3 — Webhooks & lifecycle:** raw body, verification, dedupe, safe transitions, history, events, recovery.
5. **Phase 4 — Auth/capture:** create/initiate/authorize/capture/confirm/retry/cancel, final fare integration, expiry, exceeds-auth handling.
6. **Phase 5 — Refunds:** PaymentRefund execution, partial refunds, idempotency, ADR-003 mapping, admin initiate endpoint.
7. **Phase 6 — Reconciliation & jobs:** reconciliation service/records, maintenance service, queue/worker registration, safe retries.
8. **Phase 7 — Routes/admin/security:** register routes, verify permissions, observability, ownership/RBAC/redaction.

## 3. Data model plan

- **Payment (evolved):** `paymentReference` unique, `customerId` → `CustomerProfile.id` (ADR-001), unique `rideId` → `Ride`, `fareReference`, `provider`, `amount Decimal(12,2)`, `currency`, `status`, `paymentType`, `paymentMethodId`, legacy `method`, `providerIntentId`, `providerSessionId`, `providerTransactionId` (`transactionRef` unique kept), `idempotencyKey` unique, `authorizedAt`, `authorizationExpiresAt`, `capturedAt`, `paidAt`, `failureCode`, `failureMessage`, timestamps.
- **PaymentAttempt:** `paymentId`, `attemptNumber`, `provider`, provider refs, optional saved method, `operationType`, amount/currency, status, unique `idempotencyKey`, `failureCode`, `failureMessage`, `failureRetryable`, `retryCount`, `nextRetryAt`, `hostedPaymentUrl`, `expiresAt`, `requiredAction`, sanitized `metadata`, initiated/completed timestamps.
- **PaymentTransaction:** `paymentId`, `paymentAttemptId`, `provider`, `operationType`, `providerReference`, amount/currency, status, request/response references, unique `idempotencyKey`, failure code, sanitized metadata, timestamps; unique `(provider, providerReference)`.
- **PaymentMethod:** `customerId`, `provider`, `providerMethodId`, `type`, `brand`, `lastFourDigits`, `expiryMonth`, `expiryYear`, `isDefault`, `status`; unique `(provider, providerMethodId)`, never exposed token.
- **PaymentRefund:** `paymentId`, `provider`, `providerRefundId`, unique `refundId` (Part 21), amount/currency, `status` (PENDING/PROCESSING/SUCCEEDED/FAILED/CANCELLED), `reasonCode`, `initiatedBy`, unique `idempotencyKey`, failure fields, timestamps.
- **PaymentWebhookEvent:** `provider`, `providerEventId` (unique per provider), `paymentId`, `eventType`, sanitized payload, `signatureVerified`, `processingStatus`, attempts/nextAttemptAt, timestamps, sanitized failure reason.
- **PaymentStatusHistory:** immutable append-only row per action (previous/new status, operation type, actor, provider ref, amount/currency, reason, metadata, correlation id).
- **PaymentReconciliationRecord:** payment/provider refs, internal/provider status + amounts + currency, discrepancy type, status, resolution note/by/timestamps.

## 4. Boundary & reliability rules

- Payment status is independent from Ride status; Part 17 never writes `Ride.status`.
- Part 17 never recalculates or modifies the final fare; it consumes `RideFare` / `fare.final.calculated`.
- Part 17 never mutates Part 18 wallet balances.
- Every financial operation has a scoped idempotency key; transitions are validated and applied under a row lock.
- Events are written to `outbox_events` in the same transaction as the state change using ADR-004 lower-dotted names.
- Provider timeouts produce an uncertain state (`PROCESSING`) that is reconciled before any retry/new charge.
- Refund statuses are derived on `Payment` only from `PaymentRefund` state by Part 17; no `REQUIRES_REVIEW` status exists.
