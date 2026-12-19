# Part 17 — Postman

Collection folder: **`17 - Part 17 Payment Management`** in `postman/DeliGo Ride-Sharing API.postman_collection.json`.
Environment variables: `postman/DeliGo-TVDE-Local.postman_environment.json` (`part17*` keys).

## Requests

| # | Request | Purpose |
|---|---|---|
| 00 | `POST {{baseUrl}}/payments` | Customer creates/initiates a payment |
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

## Environment variables added

`part17Run`, `part17PaymentId`, `part17PaymentReference`, `part17PaymentAmount`, `part17PaymentMethodId`,
`part17RideId`, `part17CustomerToken`, `part17AdminToken`, `part17RefundIdempotencyKey`, `part17RefundId`,
`part17WebhookEventId`, `part17WebhookSignature`, `part17WebhookBody`.

Run locally with `PAYMENT_DEFAULT_PROVIDER=MOCK` (no real RedUniq credentials).

## Verify / run

```powershell
npm run postman:verify:part17
npm run test:postman:part17
```

The verify script is read-only (no DB/Redis). The manual Postman collection expects the API running
locally with a throwaway database. Local gateway simulation uses the mock provider where configured;
no real RedUniq credentials are required.
