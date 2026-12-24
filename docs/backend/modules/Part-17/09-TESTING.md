# Part 17 — Testing

Run the deterministic Part 17 suite and the Stripe adapter suite:

```powershell
npm run test:stripe
npm run test:part17
```

- `npm run test:stripe` is an offline deterministic suite for the Stripe adapter. It injects a fake
  Stripe client into `StripeAdapter` and uses a fixed test-only webhook secret with the real Stripe
  webhook signature verifier, so no Stripe network call, database or Redis connection is made. It is
  classified as a no-infrastructure test and is also included in `npm run test:safe` / `test:all`.
- `npm run test:part17` uses the existing local-only guards:
  - `scripts/helpers/local-only-env.ts` refuses non-local DB/Redis, blocks outbound
    axios/fetch/S3/push, forces `PAYMENT_DEFAULT_PROVIDER=MOCK` before the app config is loaded
    (independent of whether local `.env` selects `STRIPE`), and clears Stripe secret/publishable/
    webhook key variables so local-only scripts cannot reach Stripe;
  - `scripts/helpers/isolated-redis-db.ts` gives the suite a dedicated local Redis DB;
  - the database name must start with `throwaway` and be local; never run against hosted/production
    or a shared database;
  - `MockPaymentGateway` is injected via the gateway registry override, so no real provider call or
    Stripe key is used by this suite.
- Real Stripe test-mode verification is manual: set local `.env` keys, `PAYMENT_DEFAULT_PROVIDER=STRIPE`,
  Postman `part17Provider=STRIPE` with local `stripeSecretKey`/`stripeWebhookSecret` values, use test
  cards/`tok_visa`, and run the single Postman `17 - Part 17 Payment Management` folder and/or Stripe
  CLI webhook forwarding. The folder's `part17Provider=MOCK` mode is the offline mock regression; no
  duplicate Stripe-only folder exists. Test keys and webhook secrets must never be committed.

## Stripe adapter coverage (`npm run test:stripe`)

`scripts/test-stripe.ts` covers: provider registry/capabilities and non-secret info; saved-method
PaymentIntent confirmation with customer attach and reuse; unconfirmed PaymentIntent creation for native confirmation (the full flow is covered by
`npm run test:part17:native`);
manual-capture authorization and capture; cancel through PaymentIntent cancel and Checkout Session
expiry; full/partial refunds and refund status mapping; PaymentIntent/refund retrieval and
reconciliation snapshots including open sessions; PaymentMethod tokenization/retrieval/detach and
already-detached fallback; Stripe card/connection/rate-limit/API error mapping and retryability;
`requires_action` redirect result and `requires_payment_method` failure metadata; Stripe
`stripe-signature` verification and mapping for payment, refund, dispute and checkout events;
zero-decimal currency conversion; and status mapping.

## Coverage (spec §25)

| Area | Cases |
|---|---|
| Payment creation (§25.1) | successful creation; invalid Customer; invalid Ride; incorrect amount; invalid method; method belonging to another Customer; duplicate request; existing pending session; repeated initialization |
| Gateway (§25.2) | successful payment; failed payment; gateway timeout; authentication required; hosted session; saved payment method; unsupported operation; invalid provider response; provider unavailable; Stripe saved/hosted/authorize/capture/cancel/refund/retrieve flows |
| Authorization & capture (§25.3) | successful authorization; failed authorization; authorization expiration; successful capture; capture failure; duplicate capture; final fare exceeds authorized; capture against expired authorization; repeated Ride completion event |
| Webhooks (§25.4) | valid webhook; invalid signature; duplicate webhook; out-of-order events; unknown payment reference; amount mismatch; currency mismatch; processing failure/recovery; delayed webhook; replay; concurrent duplicate processing; Stripe event normalization/signature verification |
| Refunds (§25.5) | full refund; partial refund; exceeds refundable; duplicate request; concurrent refund requests; failed refund; pending refund reconciliation; refund timeout unknown result (stays PROCESSING); Stripe refund mapping |
| Reliability (§25.6) | timeout unknown result; retry during processing; worker failure/recovery; reconciliation mismatch; duplicate event; concurrent operations; success after frontend timeout; late provider response; outbox delivery failure; recovery after retry exhaustion |
| Security (§25.7) | cross-customer payment access; unauthorized payment method access; unauthorized refund; webhook replay; sensitive credential exposure; operator cross-access; fleet manager permission enforcement; unauthorized admin operation; manipulated payment amount; unauthorized confirmation; Stripe provider token hidden from responses |

## Other verification commands

```powershell
npm run type-check
npm run build
npx prisma validate
npm run test:part16        # Part 16 compatibility (Payment Decimal)
npm run test:part13        # Ride lifecycle compatibility
npm run postman:verify:part17
npm run test:postman:part17
```

Manual Stripe test-mode verification (single Postman `17 - Part 17 Payment Management` folder with
`part17Provider=STRIPE` and CLI webhook forwarding) is described in [11 - Postman](./11-POSTMAN.md).
Postman manual verification: see [11 - Postman](./11-POSTMAN.md).
