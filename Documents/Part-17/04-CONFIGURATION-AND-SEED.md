# Part 17 — Configuration & Seed

Part 17 uses environment-derived configuration exposed through `config.payment` in
`src/config/index.ts` and parsed in `src/config/env.ts`. No Global Settings rows are added; gateway
credentials are never stored in ordinary settings or audit metadata.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PAYMENT_DEFAULT_PROVIDER` | `REDUNIQ` | Provider key used when a payment does not specify one. Set `STRIPE` for Stripe or `MOCK` for local simulation. |
| `PAYMENT_CURRENCY_SUPPORTED` | `EUR` | Comma-separated supported currencies. |
| `PAYMENT_MAX_AMOUNT` | `9999999999.99` | Upper bound for a single payment/refund amount. |
| `PAYMENT_SESSION_TTL_MINUTES` | `30` | Hosted payment session / action expiration TTL. |
| `PAYMENT_AUTHORIZATION_TTL_MINUTES` | `1440` | Authorization validity window before capture. |
| `PAYMENT_MAX_RETRIES` | `3` | Bounded automatic retries for retryable failures / webhook recovery. |
| `PAYMENT_RETRY_BASE_MS` | `60000` | Base exponential backoff for automatic retries. |
| `PAYMENT_RETRY_MAX_MS` | `3600000` | Cap for retry backoff. |
| `PAYMENT_STUCK_THRESHOLD_MINUTES` | `15` | Age before a stuck `INITIATED`/`PROCESSING` payment is escalated as a discrepancy. |
| `PAYMENT_REFUND_STUCK_THRESHOLD_MINUTES` | `30` | Age before a pending/processing refund is escalated. |
| `PAYMENT_RECONCILIATION_BATCH_SIZE` | `100` | Batch size for reconciliation/recovery queries. |
| `PAYMENT_MAINTENANCE_INTERVAL_SECONDS` | `60` | `payment-maintenance` BullMQ scheduler interval. |
| `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` | `300` | Timestamp tolerance for replay protection where the provider supplies a timestamp. |
| `PAYMENT_RETURN_URL` | `http://localhost:3000/payments/return` | Browser return/success URL used for Stripe Checkout and redirect-based authentication; `paymentReference` is appended as a query parameter. Must be non-localhost HTTPS in production when Stripe is the default provider. |
| `PAYMENT_CANCEL_URL` | `http://localhost:3000/payments/cancel` | Browser cancel URL for Stripe Checkout; `paymentReference` is appended as a query parameter. Must be non-localhost in production when Stripe is the default provider. |
| `STRIPE_SECRET_KEY` | empty | Stripe secret key (`sk_test_...` / `sk_live_...`) or restricted key (`rk_test_...` / `rk_live_...`) used by the backend only. Required in production when `PAYMENT_DEFAULT_PROVIDER=STRIPE`. Never expose to clients or commit. |
| `STRIPE_PUBLISHABLE_KEY` | empty | Stripe publishable key (`pk_test_...` / `pk_live_...`). This key is safe for the Customer frontend Stripe SDK; the backend validates its format but does not use it for server calls. |
| `STRIPE_WEBHOOK_SECRET` | empty | Stripe webhook signing secret (`whsec_...`) used to verify the `stripe-signature` header against the raw request body. Required in production when `PAYMENT_DEFAULT_PROVIDER=STRIPE`. |

`.env.example` documents these values with placeholders; real Stripe keys and webhook secrets belong
only in local `.env` / deployment secret storage and must never be committed. Production validation
rejects missing Stripe keys when Stripe is the default provider and rejects localhost return/cancel
URLs in that configuration.

## Stripe test-mode setup

1. In the Stripe Dashboard, switch to **Test mode** and create/use a test account.
2. From **Developers → API keys**, copy the test **Secret key** (`sk_test_...`) into
   `STRIPE_SECRET_KEY` and the test **Publishable key** (`pk_test_...`) into
   `STRIPE_PUBLISHABLE_KEY`. The publishable key also goes into the frontend app environment for
   Stripe.js / mobile SDK initialization; the secret key stays backend-only.
3. From **Developers → Webhooks**, add an endpoint pointing at this backend:
   `https://<this-backend-domain>/api/v1/webhooks/payments/stripe` and subscribe at least to:
   `payment_intent.succeeded`, `payment_intent.amount_capturable_updated`,
   `payment_intent.payment_failed`, `payment_intent.canceled`, `payment_intent.processing`,
   `payment_intent.requires_action`, `charge.refunded`, `refund.created`, `refund.updated`,
   `refund.failed`, `charge.dispute.created` and `charge.dispute.closed`.
   Copy the endpoint's **Signing secret** (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`. An endpoint
   pointing to another service/route will not update this backend; update its URL and events in
   Stripe Dashboard (or create a dedicated endpoint for this backend).
4. For local webhook delivery, use the Stripe CLI:
   `stripe listen --forward-to http://localhost:<PORT>/api/v1/webhooks/payments/stripe` and put the
   printed temporary `whsec_...` into `STRIPE_WEBHOOK_SECRET` for that local session. Make sure the
   Stripe CLI is authenticated to the same Stripe account as `STRIPE_SECRET_KEY` (for example run
   `stripe listen --api-key <sk_test_...> ...`, or select the matching profile); otherwise its
   signing secret will not match this backend. The Part 17 Postman folder with
   `part17Provider=STRIPE` can also send locally signed Stripe webhook payloads without the CLI.
5. Set `PAYMENT_DEFAULT_PROVIDER=STRIPE` in the local backend environment. Test cards and test
   PaymentMethods (`tok_visa`, `pm_...`) work only with test-mode keys; live mode additionally
   requires Stripe account/business activation and live webhook endpoint configuration.

## Gateway configuration

- `PaymentGateway` exposes non-secret metadata (`provider`, `environment`, `capabilities`,
  `supportedCurrencies`, `webhookConfigured`) and never returns credential values.
- `StripeAdapter` supports PaymentIntents (saved `pm_...` methods, automatic capture or manual
  authorization), hosted Stripe Checkout Sessions when no saved method is supplied, cancel/expire,
  full/partial refunds, PaymentIntent/session retrieval and reconciliation snapshots, PaymentMethod
  validation attachment/removal, and `stripe-signature` webhook verification. It converts EUR and
  other configured supported currencies to/from Stripe minor units (including zero-decimal
  currencies) and uses the round's idempotency key on all mutating Stripe calls.
- The Stripe adapter attaches a saved PaymentMethod to a Stripe Customer on first use (creating a
  customer with idempotency key `stripe-customer:{pmId}`) because Stripe does not allow an
  unattached PaymentMethod to be reused across PaymentIntents. Subsequent payments retrieve the
  attached customer from Stripe and reuse it; no Stripe customer secret or card data is stored in
  this codebase.
- `RedUniqAdapter` advertises all capabilities as `false` until official RedUniq API documentation
  and credentials confirm each operation; every operation returns `CAPABILITY_UNSUPPORTED`.
- `MockPaymentGateway` is the deterministic test/local simulator used by the Part 17 suite; it has a
  fixed local-only webhook secret constant and no external calls.

## Seed

No new seed rows are required. Payment rows are created through the API or tests. Part 16 baseline
pricing configs and seeded users remain unchanged.
