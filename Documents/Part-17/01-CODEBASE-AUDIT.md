# Part 17 — Existing Payment Architecture Audit (§26)

Read-only audit performed before implementation on branch `part-17-by-mesbah` (`db3d74a`).
No source, schema, migration or git state was changed for this audit. No `.env` values, hosted
databases or real payment providers were accessed.

Classification keys: **PASS**, **PARTIAL**, **FAIL**, **NOT IMPLEMENTED**, **BLOCKED**,
**NOT APPLICABLE**.

## 1. Audit summary

The Part 17 specification describes an existing checkout flow (`POST /checkout`, `CheckoutSummary`,
RedUniq `initPayment`, `savedCardToken`, RedUniq reconciliation). None of that exists in this
repository. The only payment artefact is a minimal `Payment` model in `prisma/schema/rides.prisma`
that is written by no service and only read by Part 16 reconciliation.

| Area | Verdict | Main finding |
|---|---|---|
| Checkout flow / `CheckoutSummary` | **NOT IMPLEMENTED** | No model, route, service or enum. |
| RedUniq integration | **NOT IMPLEMENTED** | No client, adapter, credentials, webhook route or provider references. **BLOCKED** on official RedUniq API documentation and credentials (§12.3, §27.1). |
| Saved-card flow | **NOT IMPLEMENTED** | No `savedCardToken`, token storage or token usage exists. |
| Payment data model | **PARTIAL** | `Payment`, `PaymentMethod`, `PaymentStatus` exist in `rides.prisma`; `amount` is `Float`, no attempts, transactions, methods, refunds, webhooks, history or reconciliation models. |
| Payment reconciliation | **PARTIAL** | Part 16 `pricing.maintenance.service.ts` compares `RideFare.finalPayableAmount` with `Payment.amount` (`PAYMENT_AMOUNT_MISMATCH`); no provider reconciliation exists. |
| Webhooks | **NOT IMPLEMENTED** | No webhook endpoint, raw-body capture, signature verification or event storage. |
| Background processing | **PARTIAL** | Durable transactional outbox (`outbox_events`, relay worker, BullMQ maintenance pattern) exists and is reusable; no payment jobs exist. |
| Domain events | **PARTIAL** | `enqueueOutboxEvent` + ADR-004 `lowercase.dotted` names exist; `fare.final.calculated`, `ride.completed`, `ride.cancelled` are published; no `payment.*` events exist. |
| Tests | **NOT IMPLEMENTED** | No payment tests exist. Local Postgres/Redis throwaway guards and test helpers are reusable. |

## 2. Findings by requirement

### 2.1 Existing Checkout Flow

| Field | Detail |
|---|---|
| Requirement | §1.2, §26.1 — audit checkout creation, `CheckoutSummary`, status transitions, payment initialization, completion, Ride relationship. |
| Existing implementation | None. `Ride` stores `paymentMethod`, `paymentMethodReference`, `estimatedFare`, `finalFare`, `currency` and `payment Payment?` (`prisma/schema/rides.prisma:141-148,193`). |
| Relevant files | `prisma/schema/rides.prisma`, `src/modules/ride/ride.creation.service.ts`, `src/modules/pricing/pricing.final.service.ts` |
| Evidence | No `CheckoutSummary` symbol in `prisma/schema` or `src`; no `/checkout` route in `src/routes/index.ts`. |
| Gap | No checkout/payment coordination record or lifecycle. |
| Risk | Implementing a second payment flow must not duplicate a checkout that does not exist; the existing `Payment` row is the natural coordination aggregate. |
| Recommended action | Evolve `Payment` into the single coordination aggregate; do not create a separate CheckoutSummary. |
| Priority | P0 |

Verdict: **NOT IMPLEMENTED**

### 2.2 Existing RedUniq Integration

| Field | Detail |
|---|---|
| Requirement | §12.3, §26.1 — client, `initPayment`, hosted URL, provider refs, response mapping, errors, webhooks, reconciliation. |
| Existing implementation | None. `RedUniq` appears only in specification documents. |
| Relevant files | — |
| Evidence | Repository-wide grep for `RedUniq`, `reduniq`, `initPayment` returns only `docs/` files. |
| Gap | Entire gateway adapter layer, status mapping and provider reconciliation are absent. |
| Risk | Inventing RedUniq endpoints, fields or signature algorithms would violate §12.3. Real credentials are unavailable. |
| Recommended action | Build the provider-independent `PaymentGateway` contract, a `MockPaymentGateway` for all tests, and a capability-gated `RedUniqAdapter` that returns `CAPABILITY_UNSUPPORTED` until official documentation confirms capabilities. |
| Priority | P0 (adapter foundation); **BLOCKED** for real wire integration |

Verdict: **NOT IMPLEMENTED** / **BLOCKED** (real provider)

### 2.3 Saved Card Flow

| Field | Detail |
|---|---|
| Requirement | §5.4, §11, §26.1 — `savedCardToken` creation, storage, usage, ownership, exposure, revocation. |
| Existing implementation | None. |
| Relevant files | — |
| Evidence | No `savedCardToken` symbol outside the specification. |
| Gap | No tokenized method storage, ownership checks or removal lifecycle. |
| Risk | Raw card data must never be stored; tokens must never be returned to clients. |
| Recommended action | Add `PaymentMethod` model storing provider references only (brand, last four, expiry, default, status); never return `providerMethodId`; capability-gate saved-card operations. |
| Priority | P0 |

Verdict: **NOT IMPLEMENTED**

### 2.4 Existing Payment Data

| Field | Detail |
|---|---|
| Requirement | §16, §26.1 — payment-related models, enums, relationships, transactions, refunds, history, constraints/indexes. |
| Existing implementation | `model Payment` (`id`, unique `rideId`, `amount Float`, `method PaymentMethod`, `status PaymentStatus`, unique `transactionRef`, `paidAt`, timestamps) and enums `PaymentMethod { CASH CARD WALLET }`, `PaymentStatus { PENDING COMPLETED FAILED REFUNDED }` in `prisma/schema/rides.prisma:75-86,420-435`. No code writes `Payment`; Part 16 reads `amount` and `status`. |
| Relevant files | `prisma/schema/rides.prisma`, `prisma/migrations/20261215135915_init/migration.sql`, `src/modules/pricing/pricing.maintenance.service.ts:108-168` |
| Evidence | `grep` of `src` shows only `pricing.maintenance.service.ts` reading `payment`; migration creates `payments` with unique `rideId` and unique `transactionRef`. |
| Gap | `Float` money; missing lifecycle statuses, payment reference, idempotency, provider/session refs, attempts, transactions, methods, refunds, webhooks, status history, reconciliation records. |
| Risk | Changing `amount` to `Decimal` must keep `roundMoney(String(payment.amount))` compatible; removing legacy `COMPLETED` status must migrate existing rows. |
| Recommended action | Move `Payment` + enums to `prisma/schema/payment.prisma`, convert `amount` to `Decimal(12,2)`, extend statuses, map old `COMPLETED` rows to `SUCCEEDED`, add the seven sub-models with constraints/indexes. |
| Priority | P0 |

Verdict: **PARTIAL**

### 2.5 Existing Background Processing

| Field | Detail |
|---|---|
| Requirement | §22.3, §23, §26.1 — reconciliation jobs, retry jobs, webhook processing, outbox integration, worker recovery. |
| Existing implementation | Transactional outbox `OutboxEvent` + `enqueueOutboxEvent` + `relayOutboxEvents` (SKIP LOCKED lease, exponential backoff, failed requeue) and BullMQ maintenance queue/worker pattern (`pricing-maintenance`, `dispatch-maintenance`). No payment jobs. |
| Relevant files | `prisma/schema/events.prisma`, `src/utils/outbox.ts`, `src/modules/events/outbox.relay.ts`, `src/worker.ts`, `src/server.ts`, `src/queues/*` |
| Evidence | `relayOutboxEvents` marks rows published only after subscribers + Redis transport succeed; maintenance workers scheduled through `upsertJobScheduler`. |
| Gap | No payment status recovery, retry, refund recovery, webhook recovery, reconciliation or session expiration jobs. |
| Risk | A second event publisher would violate the single-outbox rule; jobs must be idempotent and multi-worker safe. |
| Recommended action | Reuse `enqueueOutboxEvent` in the same transaction as payment state changes; add `payment.maintenance.service.ts` + `payment-maintenance` queue/worker with claim-based retries and SKIP LOCKED/compare-and-set transitions. |
| Priority | P0 |

Verdict: **PARTIAL** (infrastructure reusable, payment jobs **NOT IMPLEMENTED**)

### 2.6 Existing Tests

| Field | Detail |
|---|---|
| Requirement | §25, §26.1 — payment unit/integration tests with local throwaway DB/Redis and mocked provider. |
| Existing implementation | Many `scripts/test-*.ts` suites, including `test-part16-pricing.ts`; local-only guard (`scripts/helpers/local-only-env.ts`) blocks non-local DB/Redis and network; helper `isolated-redis-db.ts`, `without-step-up.ts`, `admin-permissions.ts`. No payment tests. |
| Relevant files | `scripts/test-part16-pricing.ts`, `scripts/helpers/*`, `package.json` |
| Evidence | `package.json` has `test:part13..16`; no `test:part17`. |
| Gap | No tests for Payment Management. |
| Risk | Using real provider or hosted DB in tests is forbidden. |
| Recommended action | Add `scripts/test-part17-payments.ts` (+ Postman verify/run scripts) using `MockPaymentGateway`, local Postgres/Redis and the existing guard helpers. |
| Priority | P0 |

Verdict: **NOT IMPLEMENTED**

### 2.7 Reusable Platform Capabilities

| Capability | Verdict | Reuse |
|---|---|---|
| Decimal money helpers | **PASS** | `src/utils/money.ts` (`roundMoney`, `toFixedMoney`, `Prisma.Decimal`) |
| Auth / RBAC / ownership | **PASS** | `protect()`, `adminRoute()`, `requireAdminPermission()`, `requireOwnership`, `requireOperatorScope` |
| Admin permission catalogue | **PARTIAL** | `admin:payment:view`, `admin:payment-reconciliation:view`, `admin:refund:initiate/approve/reject/view`, `admin:refund-dispute:resolve` already declared (`admin-permission-catalogue.ts:725-895`); no new codes required. |
| Admin audit | **PASS** | `AdminAuditService.record` (append-only, reason validation, projections) |
| Platform audit log | **PASS** | `AuditLog` model |
| Part 16 final fare integration | **PASS** | `fare.final.calculated` payload contains `rideId`, `rideFareId`, `finalPayableAmount`, `currency`, `customerId`, `paymentIdempotencyReference`; `RideFare` unique per Ride; approved `FareAdjustment` chain. |
| Part 13 ride events | **PASS** | `ride.completed`, `ride.cancelled` (`refundRequested`) mirrored into `outbox_events`; Part 17 subscribes via `subscribeDomainEvent`. |
| Wallet (Part 18) | **PASS** | `src/modules/wallet` exists with Decimal ledger; Part 17 does not touch wallet balances. |
| Config / settings | **PASS** | `src/config/env.ts` + `src/config/index.ts` for payment defaults; no payment Global Settings keys exist yet (env configuration is used; documented). |
| Redaction | **PASS** | `src/utils/redact.ts` (`redact`, `redactForLog`) reused for logs and sanitized metadata. |

## 3. Decisions and blockers (§27)

1. **Provider (§27.1):** RedUniq only candidate; no verified docs/credentials. Decision: provider-independent adapter + `MockPaymentGateway` + capability-gated `RedUniqAdapter` (`CAPABILITY_UNSUPPORTED` for all unverified operations). Real wire integration remains **BLOCKED**.
2. **Collection flow (§27.2):** Pre-ride creation/authorization via `POST /payments`; post-ride collection for an existing authorized payment triggered by `fare.final.calculated` / `ride.completed`; no automatic charge is created for a Ride with no payment record. Pending business approval documented.
3. **Saved methods (§27.3):** Supported only when the active gateway reports the capability; tokens stored as provider references and never exposed.
4. **Failure handling (§27.4):** Timeout/ambiguous results stay `PROCESSING` and are reconciled before any new charge; retryable conclusive failures are retried with the same idempotency key (bounded); non-retryable failures need a new customer attempt (optionally with another method).
5. **Refunds (§27.5):** Part 17 owns gateway execution (`PaymentRefund`, `refundPayment`, admin initiate endpoint); eligibility/approval stays Part 21 (`refundId` + idempotency key per ADR-003). Part 17 has no `REQUIRES_REVIEW` status.
6. **Financial/compliance (§27.6):** Part 17 does not calculate fees, VAT, Driver earnings or Operator settlement; records use existing currencies (`EUR`) and retentions; PCI scope keeps card data at the gateway.

## 4. Audit restrictions observed

- No source/schema/migration/git changes during the audit.
- No `.env` values printed; no hosted/production DB access; no real provider calls.

## 5. Post-implementation addendum — Stripe provider

The audit above is the historical Phase 0 snapshot (RedUniq blocked on official docs/credentials).
After that snapshot, Stripe was added as the first fully implemented provider: `StripeAdapter`
(`src/modules/payment/gateway/stripe/stripe.adapter.ts`) implements PaymentIntents, Stripe Checkout
Sessions, saved PaymentMethod validation/attachment, authorization/capture, cancel/expire, refunds,
retrieval/reconciliation snapshots, signed `stripe-signature` webhooks and normalized event mapping.
It is registered as `STRIPE` in `payment.gateway.registry.ts`, configured through the environment
variables documented in `04-CONFIGURATION-AND-SEED.md`, covered by `npm run test:stripe` and the
provider-aware `17 - Part 17 Payment Management` Postman folder (`part17Provider=STRIPE`). RedUniq
remains capability-gated/NOT IMPLEMENTED pending
official documentation and credentials; no schema migration was required for Stripe because provider
references already use existing string columns and indexes.
