# Part 17 — Postman

Collection file: `postman/DeliGo Ride-Sharing API.postman_collection.json`
Environment file: `postman/DeliGo-TVDE-Local.postman_environment.json`

Part 17 has two folders:

- **`17 - Part 17 Payment Management`** — deterministic local `MOCK` provider regression flow. It
  is executed by `npm run test:postman:part17` with `PAYMENT_DEFAULT_PROVIDER=MOCK` and no real
  provider/network calls.
- **`17B - Part 17 Stripe Test Mode`** — manual Stripe test-mode flow. It requires test-mode Stripe
  keys and a fresh Ride for the Customer; never put live Stripe keys in Postman.

## 1. Mock folder (`17 - Part 17 Payment Management`)

| # | Request | Purpose |
|---|---|---|
| 00 | `POST {{baseUrl}}/payments` | Customer creates/initiates a payment (MOCK) |
| 01 | `GET {{baseUrl}}/payments?limit=50` | Customer payment history |
| 02 | `GET {{baseUrl}}/payments/{{part17PaymentId}}` | Customer payment details |
| 03 | `GET {{baseUrl}}/payments/{{part17PaymentId}}/status` | Payment status |
| 04 | `POST {{baseUrl}}/payments/{{part17PaymentId}}/confirm` | Confirm/resume payment |
| 05 | `POST {{baseUrl}}/payments/{{part17PaymentId}}/retry` | Retry eligibility check (already paid → 409) |
| 06 | `GET {{baseUrl}}/payment-methods` | List saved payment methods |
| 07 | `POST {{baseUrl}}/payment-methods` | Register tokenized payment method |
| 08 | `DELETE {{baseUrl}}/payment-methods/{{part17PaymentMethodId}}` | Remove saved method |
| 09 | `POST {{baseUrl}}/webhooks/payments/mock` | Mock gateway webhook (signed request) |
| 10 | `GET {{baseUrl}}/admin/payments?limit=50` | Admin search payments |
| 11 | `GET {{baseUrl}}/admin/payments/{{part17PaymentId}}` | Admin payment details |
| 12 | `GET {{baseUrl}}/admin/payments/{{part17PaymentId}}/history` | Admin payment history |
| 13 | `POST {{baseUrl}}/admin/payments/{{part17PaymentId}}/refund` | Admin authorized refund |
| 14 | `GET {{baseUrl}}/admin/payments/reconciliation?limit=50` | Admin reconciliation results |
| 15 | `GET {{baseUrl}}/admin/payments/discrepancies?limit=50` | Admin unresolved discrepancies |

Environment variables: `part17Run`, `part17PaymentId`, `part17PaymentReference`,
`part17PaymentAmount`, `part17PaymentMethodId`, `part17RideId`, `part17CustomerToken`,
`part17AdminToken`, `part17RefundIdempotencyKey`, `part17RefundId`, `part17WebhookEventId`,
`part17WebhookSignature`, `part17WebhookBody`.

Run locally with the API configured for the mock provider (the automated runner sets this
automatically; manual runs need `PAYMENT_DEFAULT_PROVIDER=MOCK` and a throwaway database):

```powershell
npm run postman:verify:part17
npm run test:postman:part17
```

## 2. Stripe test-mode folder (`17B - Part 17 Stripe Test Mode`)

The folder drives Stripe with the TEST secret key only (`sk_test_...`); the backend must be running
with test-mode Stripe configuration and `PAYMENT_DEFAULT_PROVIDER=STRIPE`.

### Prerequisites

1. Backend `.env` (never committed):
   - `PAYMENT_DEFAULT_PROVIDER=STRIPE`
   - `STRIPE_SECRET_KEY=sk_test_...`
   - `STRIPE_PUBLISHABLE_KEY=pk_test_...` (frontend config; optional for backend calls)
   - `STRIPE_WEBHOOK_SECRET=whsec_...` (test/CLI endpoint signing secret)
   - `PAYMENT_RETURN_URL=http://localhost:3000/payments/return`
   - `PAYMENT_CANCEL_URL=http://localhost:3000/payments/cancel`
2. Postman environment (not committed): set `stripeSecretKey` to the same `sk_test_...` and
   `stripeWebhookSecret` to the same `whsec_...`. The tracked environment file only contains empty
   placeholders. Never use `sk_live_...` or a live webhook secret here.
3. API running locally with local throwaway database/Redis. For local admin refund without MFA
   step-up, run with `ADMIN_STEP_UP_ENFORCED=false` or supply a valid step-up token as for the other
   admin folders. The admin token must have `admin:payment:view` and `admin:refund:initiate`.
4. Customer token and a **fresh COMPLETED Ride owned by that Customer with no existing Payment**
   in `part17RideId` (for example from `postman/part16-fixture-setup.ts` copied into the `part17*`
   environment keys, or from your local flow). `part17AdminToken` must be an Admin/Admin with the
   payment permissions above. `part17StripeRun` is generated automatically if empty.

### Requests

| # | Request | Purpose |
|---|---|---|
| S00 | `POST https://api.stripe.com/v1/payment_methods` | Stripe test-mode API creates a card PaymentMethod from `tok_visa`; saves `part17StripePaymentMethodId` (`pm_...`). Uses `stripeSecretKey`. |
| S01 | `POST {{baseUrl}}/payment-methods` | Customer registers the Stripe `pm_...` as a saved method (`provider: STRIPE`); backend validates with Stripe and returns no provider token. |
| S02 | `POST {{baseUrl}}/payments` | Customer creates an immediate payment for `part17RideId` using the saved Stripe method; expects `201`, `provider: STRIPE`, `status: SUCCEEDED`. Saves payment id/reference/amount and PaymentIntent id. Use a fresh Ride with no existing payment. |
| S03 | `GET {{baseUrl}}/payments/{{part17StripePaymentId}}` | Confirms details and that no provider token/raw card token is exposed; captures the `pi_...` PaymentIntent reference. |
| S04 | `POST {{baseUrl}}/payments/{{part17StripePaymentId}}/confirm` | Confirms/reconciles the already successful Stripe payment (`SUCCEEDED`). |
| S05 | `POST {{baseUrl}}/webhooks/payments/stripe` | Sends a locally signed `payment_intent.succeeded` event using `stripeWebhookSecret` in Stripe `t=...,v1=...` format; expects `received: true` and `PROCESSED`/`SKIPPED`. No Stripe CLI required for this request. |
| S06 | `GET {{baseUrl}}/admin/payments?limit=50&provider=STRIPE` | Admin lists payments filtered to Stripe; expects the created payment. |
| S07 | `GET {{baseUrl}}/admin/payments/{{part17StripePaymentId}}` | Admin views full Stripe payment details. |
| S08 | `POST {{baseUrl}}/admin/payments/{{part17StripePaymentId}}/refund` | Admin initiates a `1.00 EUR` partial Stripe refund; expects a `STRIPE` refund with `re_...` provider ref. |
| S09 | `GET {{baseUrl}}/admin/payments/{{part17StripePaymentId}}/history` | Admin views Stripe payment status history. |
| S10 | `DELETE {{baseUrl}}/payment-methods/{{part17StripeLocalMethodId}}` | Customer removes the Stripe saved method; backend detaches the PaymentMethod and returns `REMOVED`. |

### Environment variables added

`stripeSecretKey`, `stripeWebhookSecret`, `part17StripeRun`, `part17StripePaymentMethodId`,
`part17StripeLocalMethodId`, `part17StripePaymentId`, `part17StripePaymentReference`,
`part17StripePaymentAmount`, `part17StripePaymentIntentId`, `part17StripeRefundId`,
`part17StripeWebhookBody`, `part17StripeWebhookTimestamp`, `part17StripeWebhookSignature`.

### Real Stripe webhook delivery (optional)

The `17B` S05 request proves the backend endpoint accepts real Stripe signatures. To receive real
Stripe events locally, use Stripe CLI:

```powershell
stripe listen --forward-to http://localhost:<PORT>/api/v1/webhooks/payments/stripe
```

Copy the temporary `whsec_...` printed by the CLI into `STRIPE_WEBHOOK_SECRET` and the Postman
`stripeWebhookSecret` variable. In Stripe Dashboard → Developers → Webhooks the endpoint URL must
point to this backend (`/api/v1/webhooks/payments/stripe`), with the Stripe events listed in
[04 - Configuration & Seed](./04-CONFIGURATION-AND-SEED.md). An endpoint pointing to a different
service/route does not update this backend.

## 3. Verify scripts

```powershell
npm run postman:verify:part17   # read-only: checks folder shapes, 16 mock + 11 Stripe requests, env keys
npm run test:postman:part17     # local throwaway DB + MOCK provider; runs the 16-request folder via Newman
npm run test:stripe             # offline Stripe adapter/unit + signature verification suite
npm run test:part17             # full Part 17 regression suite with MOCK provider
```

The verify script is read-only (no DB/Redis/network). The mock Newman runner uses local throwaway
infrastructure and MockPaymentGateway; it does not run the Stripe test-mode folder.
