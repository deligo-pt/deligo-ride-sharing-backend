# Part 17 — Validation

Validation uses Zod with `validateRequest` (`body`, `params`, `query`). All money inputs are parsed
as positive decimals with at most 2 decimal places; currency is a 3-letter uppercase ISO code.

## `POST /payments`

| Field | Rules |
|---|---|
| `rideId` | Required UUID/string |
| `paymentMethodId` | Optional string (saved method id) |
| `method` | Optional `CASH`/`CARD`/`WALLET` (default `CARD`; unsupported flows controlled error) |
| `paymentType` | Optional `IMMEDIATE`/`AUTHORIZATION`/`CAPTURE` (default `IMMEDIATE`) |
| `amount` | Optional positive decimal (≤ configured max) — must equal authoritative Part 16 amount |
| `currency` | Optional 3-letter uppercase — must equal authoritative currency |
| `idempotencyKey` | Optional string 1–128 chars; `Idempotency-Key` header also accepted |
| Forbidden keys | Raw card fields (`cardNumber`, `cvv`, `cvc`, `pan`, `expiry`, etc.) rejected with `PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN` |

## `POST /payment-methods`

| Field | Rules |
|---|---|
| `provider` | Optional provider key (default active provider) |
| `providerMethodId` | Required string 1–255 (provider token reference; never returned) |
| `type` | `CREDIT_CARD`/`DEBIT_CARD`/`CARD`/`SAVED_CARD`/`DIGITAL_WALLET`/`OTHER` |
| `brand` | Optional string ≤ 60 |
| `lastFourDigits` | Optional exactly 4 digits |
| `expiryMonth` | Optional integer 1–12 |
| `expiryYear` | Optional integer current year–2100 |
| `isDefault` | Optional boolean |
| Forbidden keys | Raw card data rejected |

## List endpoints

Pagination: `page` ≥ 1 (default 1), `limit` 1–100 (default 20). Payment history/admin search also
accept status/date filters validated against `PaymentStatus` / ISO date strings.

## `POST /payments/:paymentId/confirm`

Empty body/ignored fields; any `success`/`status` field is rejected by strict schema (frontend
success callbacks cannot influence state).

## `POST /payments/:paymentId/retry`

Optional `paymentMethodId`, optional `idempotencyKey`/`Idempotency-Key`.

## `POST /admin/payments/:paymentId/refund`

| Field | Rules |
|---|---|
| `amount` | Optional positive decimal ≤ remaining refundable (omitted = full remaining balance) |
| `currency` | Optional 3-letter uppercase; must match payment |
| `reasonCode` | Optional string ≤ 64 |
| `reason` | Required string 3–500 chars (audit reason projection validation) |
| `refundId` | Optional string (Part 21 `Refund.id`) |
| `idempotencyKey` | Optional string; `Idempotency-Key` header also accepted |

## Params / query

- `:paymentId`, `:methodId` — non-empty ids.
- `:provider` — lowercase provider key `[a-z0-9_-]{1,32}`.
- Webhook body: provider-defined JSON validated by adapter normalization; malformed shape returns
  `400 PAYMENT_WEBHOOK_INVALID_PAYLOAD`.
