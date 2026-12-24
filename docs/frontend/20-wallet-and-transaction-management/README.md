# Part 18 — Wallet & Transaction Management (Frontend Integration Guide)

Base path: `/api/v1`. All routes need `Authorization: Bearer <accessToken>`. Branch on HTTP status and
`code`, never on `message`. Amounts are strings with two decimals (`"12.50"`); the frontend never does
float arithmetic on money and never decides a balance. Currency is `EUR`.

Top-up, wallet payment and split payment are controlled by server flags that default to **off**. When
a flag is off the endpoint returns 403 (`WALLET_TOP_UP_DISABLED`, `WALLET_PAYMENT_DISABLED`,
`WALLET_SPLIT_PAYMENT_DISABLED`); hide the matching UI.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Customer app | `GET /wallet` | Wallet: `walletId`, `walletReference`, `balance`, `reservedBalance`, `pendingBalance`, `availableBalance`, `status` |
| Customer app | `GET /wallet/balance` | Available balance only |
| Customer app | `GET /wallet/transactions` | History (`page`, `limit`, `type`, `status`, `from`, `to`) |
| Customer app | `POST /wallet/top-up` | Start a top-up |
| Customer app | `POST /wallet/payments` | Pay a ride from the wallet (full or split) |
| Admin panel | `GET /admin/wallets`, `GET /admin/wallets/:walletId` | Wallet search and detail (`admin:wallet:view`) |
| Admin panel | `GET /admin/wallets/:walletId/transactions` | Wallet history (`admin:wallet:view`) |
| Admin panel | `POST /admin/wallets/:walletId/adjustments` | Request a credit or debit (`admin:financial-adjustment:create`) |
| Admin panel | `POST /admin/approvals/:approvalId/approve` | Second admin approves (`admin:financial-adjustment:approve`) |
| Admin panel | `PATCH /admin/wallets/:walletId/status` | Freeze, suspend, close, reactivate (`admin:wallet:status-change`, step-up) |
| Admin panel | `GET /admin/ledger/transactions`, `GET /admin/ledger/reconciliation` | Ledger and findings (`admin:wallet-ledger:view`, `admin:wallet-reconciliation:view`) |

## 2. Top-up

`POST /wallet/top-up` with header `Idempotency-Key: <uuid>` (generate once per user intent and reuse it
on a network retry) and body `{ "amount": "40.00", "currency": "EUR", "paymentMethodId": "…" }`.

- 201 `data.transaction` (`status: PENDING`, `transactionReference: WTX-…`) and `data.payment`
  (the Part 17 payment) and `data.paymentSheet` (present it with the Stripe SDK while the payment is
  `REQUIRES_ACTION`, then confirm, as in the
  [Part 17 guide](../19-payment-management/README.md#1a-native-stripe-integration); `null` otherwise).
  Send `stripeVersion` in the body to get an ephemeral key for your SDK. `POST /wallet/payments`
  returns `data.paymentSheet` the same way for the card part of a split payment.
- 200 with header `Idempotent-Replay: true` when the same key and amount are sent again.
- The wallet is credited **only** after the backend receives the confirmed capture. Never credit
  locally on a redirect or callback. Show the top-up as pending, then poll `GET /wallet` or
  `GET /wallet/transactions` until the transaction is `COMPLETED`, `FAILED` or `CANCELLED`.

Errors: 400 `WALLET_IDEMPOTENCY_KEY_REQUIRED`, `WALLET_TOP_UP_AMOUNT_OUT_OF_RANGE` (details carry
min/max), 409 `WALLET_IDEMPOTENCY_CONFLICT` (same key, different amount), 409
`WALLET_MAX_BALANCE_EXCEEDED`, 409 `WALLET_NOT_ACTIVE`, 403 `WALLET_TOP_UP_DISABLED`, 422
`VALIDATION_ERROR`.

## 3. Pay a ride from the wallet

`POST /wallet/payments` with `Idempotency-Key` and `{ "rideId": "…" }` for a full payment, or
`{ "rideId": "…", "walletAmount": "10.00" }` for a split payment (the remainder is a normal Part 17
payment that the customer completes as usual).

**Prepaid only:** call this right after booking, while the ride is `REQUESTED` (or `SCHEDULED`); the
amount is the ride's estimated fare. A full wallet payment starts the Driver search at once; a split
one starts it when the card part is confirmed. An unpaid ride is cancelled after the payment window.

- 201 on success, 200 with `Idempotent-Replay: true` on a repeat.
- A split payment holds the wallet part (`reservedBalance`); it is used when the card part succeeds and
  released if it is cancelled or expires. `availableBalance` already excludes reserved funds.
- Errors: 409 `WALLET_INSUFFICIENT_BALANCE`, 409 `WALLET_NOT_ACTIVE`, 409
  `WALLET_PAYMENT_ALREADY_EXISTS`, 404 `WALLET_PAYMENT_RIDE_NOT_FOUND`, 400
  `WALLET_PAYMENT_AMOUNT_INVALID` (the ride has ended, or is not waiting for payment and has no final
  fare), 403 `WALLET_PAYMENT_DISABLED`.
- A split payment's card part can answer 409 `PAYMENT_RIDE_NOT_PAYABLE`.

### Refunds to the wallet

When a paid ride ends before the trip starts (cancelled, expired, no Driver), the wallet part comes
back automatically: a `REFUND` transaction if it was debited, a `RELEASE` if it was only reserved.
A card part goes back to the card. Refresh `GET /wallet` and the history after such a ride.

## 4. Transaction object

`id`, `transactionReference`, `type` (`TOP_UP`, `RIDE_PAYMENT`, `REFUND`, `ADJUSTMENT`, `REVERSAL`,
`RESERVATION`, `RELEASE`, `REFERRAL_REWARD`, …), `status` (`PENDING`, `PROCESSING`, `COMPLETED`,
`FAILED`, `CANCELLED`, `REVERSED`), `direction` (`CREDIT`/`DEBIT`), `amount` (signed balance effect;
`"0.00"` while pending or for reservations), `grossAmount`, `currency`, `rideId`, `createdAt`,
`completedAt`. Render `direction` and `status`, not the sign.

## 5. Admin adjustments

Two administrators are always needed. The maker calls `POST /admin/wallets/:walletId/adjustments`
(`Idempotency-Key` header, body `{ adjustmentType: "CREDIT"|"DEBIT", amount, reason, evidenceReference? }`)
and gets **202** with `approvalId`, `payloadHash`, `expiresAt`. Nothing changes yet. A different
admin approves with `POST /admin/approvals/:approvalId/approve` and `{ "expectedPayloadHash": "…" }`.
The maker's own approval is refused. A debit that would overdraw fails at approval.

Status changes (`PATCH`) need `reason`; closing needs zero balance, reserved and pending. Status codes
used: 409 `WALLET_STATUS_UNCHANGED`, `WALLET_STATUS_TRANSITION_INVALID`, `WALLET_CLOSE_BLOCKED`.

## 6. Do not

- Do not compute or cache balances; always display what the API returns.
- Do not call a webhook, the ledger, or refund-to-wallet endpoints from a client: refunds to the
  wallet arrive from the backend.
- Do not retry a top-up or payment with a new `Idempotency-Key` after a timeout; reuse the original.
