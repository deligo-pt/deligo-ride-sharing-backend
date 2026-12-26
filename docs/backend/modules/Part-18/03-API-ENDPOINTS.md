# 03 - API Endpoints

Base path `/api/v1`. Responses use the standard envelope; amounts are strings with two decimals.

## Customer (role `CUSTOMER`)

| Method | Path | Notes |
|---|---|---|
| GET | `/wallet` | Wallet with balance, reserved, pending and available |
| GET | `/wallet/balance` | Available balance only |
| GET | `/wallet/transactions` | `page`, `limit`, `type`, `status`, `from`, `to` |
| POST | `/wallet/top-up` | Body `{ amount, currency?, paymentMethodId? }`, header `Idempotency-Key` required. 201, or 200 with `Idempotent-Replay: true` |
| POST | `/wallet/payments` | Body `{ rideId, walletAmount?, paymentMethodId? }`, header `Idempotency-Key` required |
| GET | `/wallet/me`, `/wallet/me/transactions` | Legacy view, every role that holds a referral reward |

## Admin

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/wallets` | `admin:wallet:view` |
| GET | `/admin/wallets/:walletId` | `admin:wallet:view` |
| GET | `/admin/wallets/:walletId/transactions` | `admin:wallet:view` |
| POST | `/admin/wallets/:walletId/adjustments` | `admin:financial-adjustment:create`. 202, needs `Idempotency-Key` |
| PATCH | `/admin/wallets/:walletId/status` | `admin:wallet:status-change` |
| GET | `/admin/ledger/transactions` | `admin:wallet-ledger:view` |
| GET | `/admin/ledger/reconciliation` | `admin:wallet-reconciliation:view` |
| POST | `/admin/approvals/:approvalId/approve` | `admin:financial-adjustment:approve` for a wallet adjustment |

## Events

Published: `wallet.transaction.completed`, `wallet.transaction.failed`, `wallet.transaction.reversed`,
`wallet.status.changed`, `wallet.adjustment.requested`, `wallet.adjustment.approved`,
`ledger.entry.posted`.

Consumed (idempotent, at-least-once):

| Event | Effect |
|---|---|
| `payment.captured`, `payment.succeeded` | `purpose=WALLET_TOP_UP`: credit the wallet. A ride payment: consume the split reservation |
| `payment.failed` | Non-terminal, ignored |
| `payment.cancelled`, `payment.expired` | End the pending top-up, or release the split reservation |
| `refund.requested` | Only when `destination` is `WALLET`: credit the wallet |
| `fare.final.calculated`, `ride.completed` | Pay a ride booked with the `WALLET` method |

`refund.requested` payload contract for a publisher that wants Part 18 to credit the wallet (Part 21 calls
the service directly and sends no `destination`): `customerId` (`CustomerProfile.id`),
`refundId`, `amount`, `currency`, `destination: 'WALLET'`, and one of `originalTransactionId` or
`rideId`; optional `idempotencyKey`, `reasonCode`. The refund total can never exceed the original.

## Internal API for Parts 19 and 20

`LedgerService.postJournal(tx, { idempotencyKey, sourceType, sourceId, lines })` and
`LedgerService.reverseJournal`. Journals must balance; posting the same key twice is a no-op.
