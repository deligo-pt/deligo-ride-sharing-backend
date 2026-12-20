# Part 17 — Postman

Collection file: `postman/DeliGo Ride-Sharing API.postman_collection.json`
Environment file: `postman/DeliGo-TVDE-Local.postman_environment.json`

Part 17 has **one** folder in the collection: **`17 - Part 17 Payment Management`**. It is
provider-aware and contains the complete 00–15 flow without duplicate Mock/Stripe folders or
duplicate requests.

## Provider switch

Set the Postman environment variable `part17Provider`:

- `STRIPE` — default for manual Stripe test-mode testing. Requires backend
  `PAYMENT_DEFAULT_PROVIDER=STRIPE`, test-mode `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`, and
  Postman environment `stripeSecretKey` / `stripeWebhookSecret` set to matching test values.
- `MOCK` — offline deterministic local regression mode. Requires backend
  `PAYMENT_DEFAULT_PROVIDER=MOCK`; no Stripe keys or network calls are used. The automated Newman
  runner sets this automatically.

The folder-level pre-request script initializes `part17Provider=STRIPE` when the variable is absent
and keeps `part17Run`. Request `01` and request `09` read `part17Provider`:

- In `STRIPE` mode, request `01`'s pre-request creates a Stripe test card PaymentMethod via
  `https://api.stripe.com/v1/payment_methods` using `tok_visa` and `stripeSecretKey`, then the
  backend validates and saves the `pm_...` reference. Request `09` signs a Stripe
  `payment_intent.succeeded` payload with `stripeWebhookSecret` in `t=...,v1=...` format and sends it
  to `/webhooks/payments/stripe`.
- In `MOCK` mode, request `01` uses `tok-postman-{{part17Run}}` and request `09` signs the mock
  payment-succeeded payload with the local mock secret and sends it to `/webhooks/payments/mock`.

## Requests (`17 - Part 17 Payment Management`)

| # | Request | Purpose |
|---|---|---|
| 00 | `GET {{baseUrl}}/payment-methods` | Customer lists saved payment methods |
| 01 | `POST {{baseUrl}}/payment-methods` | Customer registers tokenized payment method (provider-aware: Stripe `pm_...` via pre-request in `STRIPE` mode, mock token in `MOCK` mode) |
| 02 | `POST {{baseUrl}}/payments` | Customer creates/initiates payment for `part17RideId` using the saved method; expects `201`, `provider = part17Provider`, `status = SUCCEEDED`, saves payment + PaymentIntent reference |
| 03 | `GET {{baseUrl}}/payments?limit=50` | Customer payment history |
| 04 | `GET {{baseUrl}}/payments/{{part17PaymentId}}` | Customer payment details; verifies provider token/raw card token not exposed |
| 05 | `GET {{baseUrl}}/payments/{{part17PaymentId}}/status` | Payment status |
| 06 | `POST {{baseUrl}}/payments/{{part17PaymentId}}/confirm` | Confirm/resume payment |
| 07 | `POST {{baseUrl}}/payments/{{part17PaymentId}}/retry` | Retry eligibility check (already paid → 409) |
| 08 | `DELETE {{baseUrl}}/payment-methods/{{part17PaymentMethodId}}` | Customer removes saved method (Stripe detaches PaymentMethod in `STRIPE` mode) |
| 09 | `POST {{baseUrl}}/webhooks/payments/{{part17WebhookProvider}}` | Provider-signed payment succeeded webhook (Stripe `stripe-signature` or mock `x-mock-signature` chosen by `part17Provider`) |
| 10 | `GET {{baseUrl}}/admin/payments?limit=50` | Admin search payments |
| 11 | `GET {{baseUrl}}/admin/payments/{{part17PaymentId}}` | Admin payment details |
| 12 | `GET {{baseUrl}}/admin/payments/{{part17PaymentId}}/history` | Admin payment history |
| 13 | `POST {{baseUrl}}/admin/payments/{{part17PaymentId}}/refund` | Admin requests a partial refund; `202` with the approval (nothing sent yet) |
| 13b | `POST {{baseUrl}}/admin/approvals/{{part17ApprovalId}}/approve` | A second admin (`part17CheckerToken`) approves; the refund is made (mock or Stripe) |
| 13c | `GET {{baseUrl}}/admin/payments/{{part17PaymentId}}` | Admin sees the refund on the payment |
| 14 | `GET {{baseUrl}}/admin/payments/reconciliation?limit=50` | Admin reconciliation results |
| 15 | `GET {{baseUrl}}/admin/payments/discrepancies?limit=50` | Admin unresolved discrepancies |

In `STRIPE` mode the direct `pm.sendRequest` PaymentMethod creation in request `01` is a
pre-request call, so Newman reports one additional request beyond the 18 collection items.

## Environment variables

Existing Part 17 variables:

`part17Run`, `part17CustomerToken`, `part17AdminToken`, `part17RideId`, `part17PaymentId`,
`part17PaymentReference`, `part17PaymentAmount`, `part17PaymentMethodId`,
`part17RefundIdempotencyKey`, `part17RefundId`, `part17CheckerToken`, `part17ApprovalId`, `part17ApprovalPayloadHash`, `part17WebhookEventId`, `part17WebhookBody`,
`part17WebhookSignature`.

Unified provider variables added for the single folder:

`part17Provider` (default `STRIPE`; set `MOCK` for offline simulation),
`part17ProviderMethodId`, `part17PaymentIntentId`, `part17WebhookProvider`,
`part17WebhookStripeSignature`, `stripeSecretKey`, `stripeWebhookSecret`.

The tracked environment file contains empty placeholders for `stripeSecretKey` and
`stripeWebhookSecret`. Never commit real/test secrets; for manual Stripe runs paste the values into
Postman's environment **Current Value** (or use your own untracked local environment copy). The
single folder uses only these unified `part17*` variables and has no duplicate provider folder or
duplicate request flow.

## 1. Automated mock verification

The mock folder flow requires a local throwaway database/Redis and the API configured for MOCK; the
runner sets `part17Provider=MOCK` and starts an in-process API with `MockPaymentGateway`:

```powershell
npm run postman:verify:part17   # read-only: one folder, 18 provider-aware requests, env keys, no duplicates
npm run test:postman:part17     # local throwaway DB + MOCK provider; runs the 16-request folder via Newman
npm run test:stripe             # offline Stripe adapter/unit + signature verification suite
npm run test:part17             # full Part 17 regression suite with MOCK provider
```

## 2. Manual Stripe test-mode run

### Prerequisites

1. Backend `.env` (never committed):
   - `PAYMENT_DEFAULT_PROVIDER=STRIPE`
   - `STRIPE_SECRET_KEY=sk_test_...`
   - `STRIPE_PUBLISHABLE_KEY=pk_test_...` (frontend config; optional for backend calls)
   - `STRIPE_WEBHOOK_SECRET=whsec_...` (must belong to the same Stripe account as the key)
   - `PAYMENT_RETURN_URL=http://localhost:3000/payments/return`
   - `PAYMENT_CANCEL_URL=http://localhost:3000/payments/cancel`
2. Postman environment `DeliGo-TVDE-Local`:
   - `part17Provider=STRIPE`
   - `stripeSecretKey` = same test secret key (Current Value)
   - `stripeWebhookSecret` = same test signing secret (Current Value)
   - Never use `sk_live_...` or a live webhook secret here.
3. API running locally (for the running Stripe CLI forwarding target, use port `5000`). For local
   admin refund without MFA step-up, run with `ADMIN_STEP_UP_ENFORCED=false` or supply a valid
   step-up token as for the other admin folders; the admin token must have `admin:payment:view` and
   `admin:refund:initiate`, and `part17CheckerToken` must belong to a **different** admin holding
   `admin:refund:approve` (maker-checker refuses self-approval).
4. Customer token and a **fresh COMPLETED Ride owned by that Customer with no existing Payment**
   in `part17RideId` (for example from `postman/part16-fixture-setup.ts` copied into the `part17*`
   environment keys, or from your local flow). `part17AdminToken` must be an Admin with the payment
   permissions above. `part17Run` is generated automatically if empty.

### Stripe run notes

- Request `01` creates a Stripe test PaymentMethod using `tok_visa` via `stripeSecretKey`; request
  `02` creates the immediate Stripe payment and expects `SUCCEEDED` with `provider=STRIPE`.
- Request `09` proves the backend webhook endpoint accepts real Stripe signatures using
  `stripeWebhookSecret`; it does not require the Stripe CLI.
- For real Stripe event delivery locally, run the Stripe CLI authenticated to the **same account** as
  the test keys:
  `stripe listen --api-key <sk_test_...> --forward-to http://localhost:5000/api/v1/webhooks/payments/stripe`
  (or login/select that account profile and run `stripe listen --forward-to ...`). The signing secret
  printed by that listener must match backend `STRIPE_WEBHOOK_SECRET` and Postman
  `stripeWebhookSecret`; `stripe listen --print-secret --api-key <sk_test_...>` prints the current
  account's CLI signing secret. An endpoint pointing to a different service/route or an old account
  does not update this backend.
- In Stripe Dashboard → Developers → Webhooks the endpoint URL must point to this backend
  (`/api/v1/webhooks/payments/stripe`) with the Stripe events listed in
  [04 - Configuration & Seed](./04-CONFIGURATION-AND-SEED.md).

## 3. Mock manual run

For manual mock testing, set backend `PAYMENT_DEFAULT_PROVIDER=MOCK` and Postman
`part17Provider=MOCK`; request `01` uses a local mock token and request `09` signs the mock webhook
with `x-mock-signature`. No Stripe keys or network calls are used.
