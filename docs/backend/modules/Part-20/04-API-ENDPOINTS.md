# 04 - API Endpoints

Base path `/api/v1`. Lists take `page` and `limit` (maximum 100) and return `meta`. Amounts are
strings with two decimals, in EUR. Every admin write takes a `reason` of 10 to 500 characters.

## Operator (owner only)

| Method | Path | Notes |
|---|---|---|
| GET | `/operator/finance/summary` | Balances |
| GET | `/operator/finance/revenue` | `from`, `to`, `driverId`, `rideId`, `rideReference`, `revenueStatus`, `agreementId`, `currency` |
| GET | `/operator/finance/revenue/:revenueId` | Calculation, agreement terms, adjustments, holds, settlements |
| GET | `/operator/finance/settlements` | `from`, `to`, `settlementStatus`, `settlementReference`, `currency` |
| GET | `/operator/finance/settlements/:settlementId` | Frozen calculation and status history |
| POST | `/operator/finance/settlements` | `amount` (optional). Needs `Idempotency-Key`. 201, or 200 for a repeat |
| POST | `/operator/finance/settlements/:settlementId/cancel` | Until it is sent |
| GET | `/operator/finance/adjustments` | `from`, `to`, `adjustmentType`, `currency` |
| GET | `/operator/finance/reports` | Revenue filters, `settlementStatus`, `transactionType`, `period` (`day`, `week`, `month`) |
| GET, POST | `/operator/finance/destinations` | Settlement accounts, masked |
| PATCH | `/operator/finance/destinations/:destinationId` | One of `isDefault: true`, `verificationStatus: DEACTIVATED`, or account details |

## Fleet Manager

| Method | Path | Permission |
|---|---|---|
| GET | `/fleet/finance/summary`, `/revenue`, `/reports` | `OPERATOR_FINANCE_VIEW` |
| GET | `/fleet/finance/driver-earnings` | `EARNING_VIEW` |
| GET | `/fleet/finance/settlements` | `OPERATOR_SETTLEMENT_VIEW` |

The report leaves out `settlements` and `dailyReports` without `OPERATOR_SETTLEMENT_VIEW`.

## Administrator

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/operators/finance` | `admin:operator-finance:view` |
| GET | `/admin/operators/:operatorId/finance` | `admin:operator-finance:view` |
| PUT | `/admin/operators/:operatorId/finance/settlement-configuration` | `admin:settlement-config:manage` |
| POST | `/admin/operators/:operatorId/finance/adjustments` | `admin:financial-adjustment:create`. 202, needs `Idempotency-Key` |
| POST | `/admin/operators/:operatorId/finance/holds` | `admin:operator-hold:create` |
| POST | `/admin/operators/:operatorId/finance/holds/:holdId/release` | `admin:operator-hold:release`. 202 |
| GET | `/admin/operator-revenue`, `/:revenueId` | `admin:operator-finance:view` |
| GET | `/admin/operator-settlements`, `/:settlementId` | `admin:settlement:view` |
| POST | `/admin/operator-settlements/:settlementId/approve` | `admin:settlement:approve`. 202 |
| POST | `/admin/operator-settlements/:settlementId/reject` | `admin:settlement:reject` |
| POST | `/admin/operator-settlements/:settlementId/retry` | `admin:settlement:retry` |
| POST | `/admin/operator-settlement-destinations/:destinationId/{verify,reject,suspend}` | `admin:settlement-destination:verify` |
| GET | `/admin/operator-agreements`, `/:agreementId` | `admin:operator-finance:view` |
| POST | `/admin/operator-agreements`, `/:agreementId/versions` | `admin:operator-agreement:manage`. Creates a draft |
| POST | `/admin/operator-agreements/:agreementId/submit` | `admin:operator-agreement:manage`. 202 when an approval is needed, else 200 |
| POST | `/admin/operator-agreements/:agreementId/{suspend,activate,terminate}` | `admin:operator-agreement:manage` |

A 202 answer holds `data.approval` with `approvalId` and `payloadHash`; a second administrator decides
at `POST /admin/approvals/:id/approve`.

`POST /webhooks/operator-settlements/status` is for the provider only and needs its signature.

## Validation

| Subject | Rules |
|---|---|
| Agreement terms | Rates are always stated and must fit the type: `COMMISSION_BASED` a commission only, `FIXED_FEE` a `fixedServiceFee` only, `REVENUE_SHARE` a percentage share, `HYBRID` at least two of the three, `CUSTOM` any. Percentages up to 100 |
| Configuration | `settlementDay` 1 to 7 for `WEEKLY` and `BIWEEKLY`, 1 to 28 for `MONTHLY`, none otherwise. `ON_DEMAND` and `CONTRACT_SPECIFIC` cannot be automatic |
| Hold | An `amount` or an `operatorRevenueId`, not both; neither means the whole Operator |
| Adjustment | `amount` is positive and the type gives the direction. `REVENUE_REVERSAL` and `SETTLEMENT_REVERSAL` take no amount. `REFUND`, `CHARGEBACK` and `REVENUE_REVERSAL` need `operatorRevenueId` |
| Account | IBAN checksum, optional BIC, EUR only |

## Events

| Direction | Events |
|---|---|
| Consumed | `ride.completed`, `fare.final.calculated`, `earning.created`, `payment.captured`, `payment.succeeded`, `payment.disputed`, `payment.refund.succeeded`, `refund.succeeded` |
| Published | `operator.revenue.recorded`, `operator.revenue.reversed`, `operator.settlement.created`, `operator.settlement.approved`, `operator.settlement.succeeded`, `operator.settlement.failed` |
