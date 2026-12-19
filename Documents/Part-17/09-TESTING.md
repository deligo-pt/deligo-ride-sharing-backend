# Part 17 — Testing

Run the Part 17 suite:

```powershell
npm run test:part17
```

All tests use the existing local-only guards:

- `scripts/helpers/local-only-env.ts` — refuses non-local DB/Redis, blocks outbound axios/fetch/S3/push.
- `scripts/helpers/isolated-redis-db.ts` — dedicated local Redis DB.
- `scripts/helpers/local-only-env` requires a throwaway local PostgreSQL database; never hosted
  Supabase/production, never real RedUniq credentials or transactions, never reads/prints `.env`
  secrets.
- `MockPaymentGateway` is injected via the gateway registry override; no real provider call is made.

## Coverage (spec §25)

| Area | Cases |
|---|---|
| Payment creation (§25.1) | successful creation; invalid Customer; invalid Ride; incorrect amount; invalid method; method belonging to another Customer; duplicate request; existing pending session; repeated initialization |
| Gateway (§25.2) | successful payment; failed payment; gateway timeout; authentication required; hosted session; saved payment method; unsupported operation; invalid provider response; provider unavailable |
| Authorization & capture (§25.3) | successful authorization; failed authorization; authorization expiration; successful capture; capture failure; duplicate capture; final fare exceeds authorized; capture against expired authorization; repeated Ride completion event |
| Webhooks (§25.4) | valid webhook; invalid signature; duplicate webhook; out-of-order events; unknown payment reference; amount mismatch; currency mismatch; processing failure/recovery; delayed webhook; replay; concurrent duplicate processing |
| Refunds (§25.5) | full refund; partial refund; exceeds refundable; duplicate request; concurrent refund requests; failed refund; pending refund reconciliation; refund timeout unknown result (stays PROCESSING) |
| Reliability (§25.6) | timeout unknown result; retry during processing; worker failure/recovery; reconciliation mismatch; duplicate event; concurrent operations; success after frontend timeout; late provider response; outbox delivery failure; recovery after retry exhaustion |
| Security (§25.7) | cross-customer payment access; unauthorized payment method access; unauthorized refund; webhook replay; sensitive credential exposure; operator cross-access; fleet manager permission enforcement; unauthorized admin operation; manipulated payment amount; unauthorized confirmation |

## Other verification commands

```powershell
npm run type-check
npm run build
npx prisma validate
npm run test:part16        # Part 16 compatibility (Payment Decimal)
npm run test:part13        # Ride lifecycle compatibility
npm run postman:verify:part17
```

Postman manual verification: see [11 - Postman](./11-POSTMAN.md).
