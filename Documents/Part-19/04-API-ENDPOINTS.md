# 04 - API Endpoints

Base path `/api/v1`, standard envelope. Amounts are strings with two decimals; the currency is EUR.
Lists take `page` and `limit` (at most 100).

## Driver

| Method | Path | Notes |
|---|---|---|
| GET | `/driver/earnings` | `from`, `to`, `status`, `rideReference`, `earningType`, `operatorId` |
| GET | `/driver/earnings/summary` | Balances, and `availableByOperator` |
| GET | `/driver/earnings/by-period` | `period` = `day`, `week`, `month` (Lisbon time); last 90 days by default |
| GET | `/driver/earnings/:earningId` | With the calculation and adjustments |
| GET | `/driver/payouts` | `status`, `payoutReference`, `from`, `to` |
| POST | `/driver/payouts` | `Idempotency-Key` header. Body `{ amount?, destinationId?, operatorId? }`. 201, or 200 for a replay |
| GET | `/driver/payouts/:payoutId` | |
| POST | `/driver/payouts/:payoutId/cancel` | |
| GET, POST | `/driver/payout-destinations` | Body `{ accountHolderName, iban, bankName?, bic?, currency? }` |
| POST | `/driver/payout-destinations/:destinationId/default` | |
| DELETE | `/driver/payout-destinations/:destinationId` | Deactivates it |

## Operator and Fleet Manager

| Method | Path | Notes |
|---|---|---|
| GET | `/operator/driver-earnings`, `/summary`, `/report`, `/:earningId` | Fleet Manager needs `EARNING_VIEW` |
| GET | `/operator/driver-payouts`, `/:payoutId` | Fleet Manager needs `PAYOUT_VIEW` |
| POST | `/operator/driver-payouts/:payoutId/review` | `{ decision: APPROVE or REJECT, reason }`. Fleet Manager needs `PAYOUT_REVIEW` |
| GET, POST | `/operator/earning-policies` | Owner only, behind a flag |
| GET | `/operator/earning-policies/:policyId` | |
| POST | `/operator/earning-policies/:policyId/versions`, `/activate`, `/deactivate` | `/activate` and `/deactivate` need responsibility `OPERATOR`; otherwise 403 `EARNING_POLICY_ADMIN_APPROVAL_REQUIRED` |

## Administrator

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/earnings`, `/summary`, `/report`, `/issues`, `/reconciliation`, `/:earningId` | `admin:earning:view` |
| POST | `/admin/earnings/:earningId/hold` | `admin:earning:hold` |
| POST | `/admin/earnings/:earningId/release` | `admin:earning:release`. 202 |
| POST | `/admin/earnings/:earningId/adjust` | `admin:financial-adjustment:create`. 202, needs `Idempotency-Key` |
| GET | `/admin/earning-policies`, `/:policyId` | `admin:earning-policy:view` |
| POST | `/admin/earning-policies`, `/:policyId/versions`, `/activate`, `/deactivate` | `admin:earning-policy:manage` |
| GET | `/admin/payouts`, `/:payoutId` | `admin:payout:view` |
| POST | `/admin/payouts/:payoutId/approve` | `admin:payout:approve`. 202 |
| POST | `/admin/payouts/:payoutId/reject` | `admin:payout:reject` |
| POST | `/admin/payouts/:payoutId/retry` | `admin:payout:retry` |
| POST | `/admin/payouts/:payoutId/override` | `admin:payout:override`. 202. `{ outcome, reason, evidenceReference }` |
| GET | `/admin/payout-destinations`, `/:destinationId` | `admin:payout:view` |
| POST | `/admin/payout-destinations/:destinationId/verify`, `/reject`, `/suspend` | `admin:payout-destination:verify` |

A 202 returns `data.approval` with `approvalId` and `payloadHash`. Nothing happens until another
administrator calls `POST /admin/approvals/:approvalId/approve` with `{ expectedPayloadHash }`.

## Webhook

`POST /webhooks/payouts/:provider`, authenticated by the provider's signature over the raw body only
(mock: header `x-mock-payout-signature`, HMAC-SHA256 hex).

## Report

`/report` returns `customerFares` (final fares and the tax in them), `driverEarnings` (the summary
fields), `payouts` by status, `adjustments` by type and `openReconciliationFindings`.
`outstandingPlatformPayable` is what the platform still owes Drivers, reserved and held amounts
included. With an Operator, every figure covers only that Operator.

## Validation

- `reason`: 10 to 500 characters. Unknown body fields are refused.
- IBAN: ISO 13616 check digits; a Portuguese IBAN has 25 characters. BIC: 8 or 11 characters.
- `evidenceReference`: 3 to 128 letters, digits and `. _ : / -`.
- A policy needs the rates of its type, and at least one fare component when it pays a percentage.

## Events

Consumed: `ride.completed`, `fare.final.calculated`, `fare.adjusted`, `payment.refund.succeeded` (the
refunded sum is `refundAmount`; `amount` is the whole payment), `driver.account.status.changed`.

Published: `earning.created`, `earning.available`, `earning.held`, `earning.reversed`,
`earning.adjusted`, `payout.requested`, `payout.approved`, `payout.rejected`, `payout.succeeded`,
`payout.failed`. Releasing a hold publishes `earning.available`.
