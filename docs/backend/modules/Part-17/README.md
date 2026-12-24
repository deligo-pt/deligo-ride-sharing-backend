# Part 17 — Payment Management System

> **Superseded (native mobile flow):** the backend no longer creates Stripe Checkout Sessions and no
> longer reads `PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`. `POST /payments` creates a PaymentIntent
> that the app confirms with the Stripe SDK; each Customer has one Stripe customer
> (`customer_profiles.stripeCustomerId`). The text below about Checkout applies only to payments
> created before the change, whose sessions are still retrieved, expired and matched by webhooks.
> Current flow: [frontend guide](../../../frontend/19-payment-management/README.md#1a-native-stripe-integration).

Backend documentation for Part 17: provider-independent payment lifecycle, payment intents and
attempts, gateway adapter layer (`StripeAdapter` for Stripe test/live, `MockPaymentGateway` for
tests, capability-gated RedUniq adapter), hosted payment sessions, authorization and capture,
webhook verification and deduplication, saved payment methods, gateway refunds, idempotency,
status history, reconciliation, maintenance jobs, monitoring and tests.

Part 17 coordinates payments only. Part 13 owns Ride lifecycle/completion, Part 16 is the only fare
authority, Part 18 owns wallet balances/ledger, Part 21 owns refund eligibility/approval, and Driver
Earnings / Operator Settlement remain separate modules. `customerId` means `CustomerProfile.id`
(ADR-001). Refund statuses on `Payment` are derived only from `PaymentRefund` records (ADR-003).
Events use ADR-004 `lowercase.dotted` names through `outbox_events`.

| Document | Contents |
|---|---|
| [01 - Codebase Audit](../../archive/Part-17/01-CODEBASE-AUDIT.md) | §26 audit report with PASS/PARTIAL/FAIL/NOT IMPLEMENTED/BLOCKED/N/A findings |
| [02 - Implementation Plan](../../archive/Part-17/02-IMPLEMENTATION-PLAN.md) | Finalized plan, recorded decisions and phase order |
| [03 - Database Schema](./03-DATABASE-SCHEMA.md) | Prisma payment models/enums, constraints, migration |
| [04 - Configuration & Seed](./04-CONFIGURATION-AND-SEED.md) | Payment env configuration and gateway capability configuration |
| [05 - API Endpoints](./05-API-ENDPOINTS.md) | Customer, webhook and admin endpoints, internal operations |
| [06 - Workflows](./06-WORKFLOWS.md) | Payment lifecycle, authorization/capture, webhooks, refunds, retries, reconciliation |
| [07 - Roles & Permissions](./07-ROLES-AND-PERMISSIONS.md) | Role matrix, ownership, admin permission codes, step-up and audit |
| [08 - Errors](./08-ERRORS.md) | Part 17 error codes and HTTP statuses |
| [09 - Testing](./09-TESTING.md) | `test:part17`, `test:stripe`, local isolated infrastructure, mocked gateway rules |
| [10 - Validation](./10-VALIDATION.md) | Request validation rules |
| [11 - Postman](./11-POSTMAN.md) | Single provider-aware Part 17 folder (`part17Provider=MOCK|STRIPE`), environment variables and requests |
| [12 - What I Did](./12-WHAT-I-DID.md) | Delivered scope, decisions and boundaries |

## Quick summary

- **Single aggregate:** `Payment` (evolved) with unique `paymentReference`, unique `rideId`,
  `Decimal(12,2)` amount, `customerId` = `CustomerProfile.id`, and part 16 `fareReference`.
- **Attempts & transactions:** `PaymentAttempt` per logical attempt and `PaymentTransaction` per
  gateway operation, with scoped idempotency keys and sanitized metadata only.
- **Gateway adapters:** `PaymentGateway` contract, `StripeAdapter` (PaymentIntents, Checkout
  Sessions, saved PaymentMethods, refunds, signed webhooks, reconciliation, test/live keys),
  `MockPaymentGateway` for deterministic tests, and capability-gated `RedUniqAdapter` returning
  `CAPABILITY_UNSUPPORTED` until official provider capabilities exist.
- **Stripe:** configured through `PAYMENT_DEFAULT_PROVIDER=STRIPE`, `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY` (client-side config), `PAYMENT_RETURN_URL` and
  `PAYMENT_CANCEL_URL`; webhook endpoint `POST /api/v1/webhooks/payments/stripe`.
- **Security:** provider references only for saved methods, tokens never returned/logged, raw-body
  webhook signature verification, ownership/RBAC/operator-scope checks, admin audit trail.
- **Reliability:** row-locked transitions, transactional outbox events, ambiguous timeouts kept
  `PROCESSING` for reconciliation, bounded retries with backoff, idempotent maintenance jobs.
