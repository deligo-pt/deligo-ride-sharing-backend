# Part 20 — Operator Revenue & Settlement (Frontend Integration Guide)

Base path: `/api/v1`. All routes need `Authorization: Bearer <accessToken>`. Branch on HTTP status and
`code`, never on `message`. Amounts are strings in EUR with two decimals (`"12.50"`); never calculate a
balance in the frontend. An amount can be negative (a debt).

Everything here is controlled by server flags that default to **off**. Until the server calculates
revenue, lists are empty and balances are `"0.00"`. Hide "Request settlement" on 403
`OPERATOR_SETTLEMENT_DISABLED`, `OPERATOR_SETTLEMENT_SELF_SERVICE_DISABLED` or
`OPERATOR_PAYABLE_NOT_RECOGNISED`.

The figures are operational. They are not invoices, VAT or accounting documents: do not label them so.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Operator owner | `GET /operator/finance/summary` | Balances |
| Operator owner | `GET /operator/finance/revenue`, `/revenue/:revenueId` | Revenue per Ride |
| Operator owner | `GET, POST /operator/finance/settlements`, `GET /:settlementId`, `POST /:settlementId/cancel` | Settlements |
| Operator owner | `GET /operator/finance/adjustments` | Applied adjustments |
| Operator owner | `GET /operator/finance/reports` | Statement and reports |
| Operator owner | `GET, POST /operator/finance/destinations`, `PATCH /:destinationId` | Settlement accounts |
| Fleet Manager | `GET /fleet/finance/summary`, `/revenue`, `/reports` | Needs `OPERATOR_FINANCE_VIEW` |
| Fleet Manager | `GET /fleet/finance/driver-earnings` | Needs `EARNING_VIEW`; same rows as [Driver earnings](../21-driver-earnings-and-payouts/README.md) |
| Fleet Manager | `GET /fleet/finance/settlements` | Needs `OPERATOR_SETTLEMENT_VIEW` |
| Admin panel | `/admin/operators…/finance`, `/admin/operator-revenue`, `/admin/operator-settlements`, `/admin/operator-agreements`, `/admin/operator-settlement-destinations` | See section 6 |

A Fleet Manager with several active Operator memberships must send `X-Operator-Id` (400
`RBAC_OPERATOR_SCOPE_REQUIRED`). A missing permission is 403 `RBAC_PERMISSION_DENIED`; another
Operator's id is 403 `RBAC_RESOURCE_FORBIDDEN`. Fleet Managers cannot change anything here.

### Query parameters

| List | Parameters |
|---|---|
| Revenue | `page`, `limit`, `from`, `to`, `driverId`, `rideId`, `rideReference`, `revenueStatus`, `agreementId`, `currency`; Admin also `operatorId` |
| Settlements | `page`, `limit`, `from`, `to`, `settlementStatus`, `settlementReference`, `currency`; Admin also `operatorId` |
| Adjustments | `page`, `limit`, `from`, `to`, `adjustmentType`, `currency` |
| Report | The revenue parameters, `settlementStatus`, `transactionType`, `period` (`day` default, `week`, `month`) |
| `/admin/operators/finance` | `page`, `limit`, `search` (name, or exact Operator reference) |
| `/admin/operator-agreements` | `page`, `limit`, `operatorId`, `agreementKey`, `status` |

`page` starts at 1, `limit` defaults to 20 (maximum 100). `from` after `to` is a 422.

### Response shapes

The envelope is `{ success, statusCode, message, meta?, data? }`. `data` holds one of `summary`,
`revenue` (a list or one record), `settlements`, `settlement`, `adjustments`, `report`,
`destinations`, `destination`, `operators`, `finance`, `configuration`, `hold`, `agreements`,
`agreement`, `approval`.

| Object | Fields |
|---|---|
| Summary | `operatorId`, `currency`, `revenueCount`, `pendingRevenue`, `confirmedRevenue`, `availableForSettlement`, `onHoldAmount`, `settlementsBlocked`, `reservedForSettlement`, `processingSettlement`, `settledAmount`, `adjustments`, `reversedAmount`, `outstandingBalance`, `totalGrossEligibleRevenue`, `totalPlatformCommission`, `totalDeductions`, `totalOperatorRevenue` |
| Revenue | `id`, `revenueReference`, `operatorId`, `rideId`, `rideReference`, `rideCompletedAt`, `driverId`, `grossEligibleAmount`, `driverEarningAmount` (or `null`), `platformCommission`, `deductions`, `operatorRevenue`, `adjustments`, `payableAmount`, `settledAmount`, `reservedAmount`, `outstandingAmount`, `currency`, `revenueStatus`, `commercialAgreementId`, `agreementVersion`, `calculatedAt`, `confirmedAt`, `availableAt` |
| Revenue detail | Also `agreement` (the terms used), `calculationBreakdown`, `adjustmentHistory`, `activeHolds` (`holdType`, `createdAt`), `settlements` (`settlementId`, `settlementReference`, `settlementStatus`, `amount`) |
| Settlement | `id`, `settlementReference`, `operatorId`, `settlementPeriodStart`, `settlementPeriodEnd`, `grossRevenue`, `platformCommission`, `deductions`, `adjustments`, `previousOutstandingBalance`, `settlementAmount`, `currency`, `settlementStatus`, `destination`, `failureCode`, `requestedAt`, `approvedAt`, `processedAt`, `completedAt` |
| Settlement detail | Also `calculation` (every included record) and `history` (`action`, `previousStatus`, `newStatus`, `createdAt`) |
| Adjustment | `id`, `adjustmentReference`, `adjustmentType`, `amount` (signed), `currency`, `description`, `operatorRevenueId`, `settlementId`, `status`, `createdAt`, `approvedAt` |
| Settlement account | `id`, `destinationType`, `accountHolderName`, `legalEntityName`, `bankName`, `maskedAccountDetails`, `currency`, `verificationStatus`, `verifiedAt`, `statusReason`, `isDefault`, `createdAt`, `updatedAt` |
| Report | `from`, `to`, `currency`, `balances` (a summary), `statement`, `revenueByPeriod`, `driverSummaries`, `adjustments`, `refundAdjustments`, `chargebackAdjustments`, `payableTransactions`, `financialHolds`, `rides` (paged by `meta`), and for whoever may see settlements `settlements`, `dailyReports` |
| `statement` | `openingBalance`, `newOperatorRevenue`, `grossEligibleRevenue`, `platformCommission`, `contractualDeductions`, `approvedAdjustments`, `completedSettlements`, `reversedSettlements`, `closingBalance`, `settlementReservations`, `outstandingPayable` |

`closingBalance` = `openingBalance` + `newOperatorRevenue` + `approvedAdjustments` -
`completedSettlements` + `reversedSettlements`.

## 2. Balances

| Field | Show as |
|---|---|
| `pendingRevenue` | Waiting for the Customer payment |
| `confirmedRevenue` | Confirmed, not available yet |
| `availableForSettlement` | Can be settled now |
| `onHoldAmount` | Held for review |
| `reservedForSettlement` | In a settlement that was not sent yet |
| `processingSettlement` | Being transferred |
| `settledAmount` | Settled |
| `outstandingBalance` | What the platform owes in total; negative means a debt that the next settlement recovers |

`settlementsBlocked: true` means a hold covers the whole Operator: disable the request button.

| `revenueStatus` | Meaning |
|---|---|
| `PENDING`, `PROCESSING` | Waiting for the payment |
| `CONFIRMED` | Paid by the Customer |
| `AVAILABLE_FOR_SETTLEMENT` | Can be settled |
| `ON_HOLD` | A refund, a dispute or an administrator holds it |
| `PARTIALLY_SETTLED`, `SETTLED` | Partly or fully transferred |
| `ADJUSTED` | Changed by an adjustment; what is left can still be settled |
| `REVERSED` | Cancelled in full |

A Ride can appear a little later than it was completed: the server waits for the final fare, the
payment and the agreement. Cash Rides never appear.

## 3. Settlement account

`POST /operator/finance/destinations`

```json
{ "accountHolderName": "Empresa Lda", "legalEntityName": "Empresa Lda", "iban": "PT50000201231234567890154", "bankName": "Banco", "bic": "CGDIPTPL" }
```

`accountHolderName` (2 to 140 characters) and `iban` are required; `legalEntityName` (2 to 200),
`bankName` and `bic` are optional; unknown fields are refused. Only `maskedAccountDetails` is ever
returned, so do not store the IBAN. The account starts as `PENDING_VERIFICATION`; an administrator
verifies it, and the first verified one becomes the default. Show `statusReason` when it is
`REJECTED` or `SUSPENDED`.

`PATCH /operator/finance/destinations/:id` takes exactly one kind of change:

| Body | Effect |
|---|---|
| `{ "isDefault": true }` | Makes a `VERIFIED` account the default |
| `{ "verificationStatus": "DEACTIVATED" }` | Removes it from the list |
| Any account field | Changes it and starts verification again |

Changing or removing an account that an open settlement uses is 409 `OPERATOR_DESTINATION_IN_USE`.

## 4. Requesting a settlement

`POST /operator/finance/settlements` with header `Idempotency-Key: <uuid>`. Create the key once per tap
and send the same key again after a network error. Body `{ "amount": "40.00" }`, or `{}` for everything
available. 201 is a new settlement; 200 is a replay. One settlement can be open at a time.

| `settlementStatus` | Show |
|---|---|
| `DRAFT`, `PENDING_REVIEW` | Waiting for approval; can be cancelled |
| `APPROVED` | On its way; can still be cancelled |
| `PROCESSING` | On its way |
| `SUCCEEDED` | Transferred |
| `FAILED`, `REJECTED`, `CANCELLED` | Not transferred; the amount is available again |
| `REQUIRES_REVIEW` | Being confirmed with the bank. **Do not show it as failed** |

An `APPROVED` settlement can go back to `PENDING_REVIEW` when an account or a hold changed. The server
can also cancel an unsent settlement when a refund changes the amounts. Automatic settlements appear in
the same list. The transfer runs in the background: refresh the settlement or react to the notification.

## 5. Errors to handle

Values named in the last column arrive in `errorSources`: `path` is the name, `message` the value.

| Code | Action | Values |
|---|---|---|
| `OPERATOR_DESTINATION_REQUIRED` (422), `OPERATOR_DESTINATION_NOT_VERIFIED` (409) | Open the accounts screen | `status` |
| `OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE` (409), `OPERATOR_SETTLEMENT_PARTIAL_NOT_ENABLED` (422) | Show the available amount | `available` |
| `OPERATOR_SETTLEMENT_BELOW_MINIMUM` (422) | Show the minimum | `minimum` |
| `OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS` (409) | Link to the open settlement | |
| `OPERATOR_SETTLEMENT_ON_HOLD`, `OPERATOR_SETTLEMENT_RECONCILIATION_REQUIRED`, `OPERATOR_SETTLEMENT_AGREEMENT_NOT_VALID` (409) | Say that the platform is reviewing the account | |
| `OPERATOR_SETTLEMENT_CONFIGURATION_REQUIRED` (422) | Say that settlements are not set up yet | |
| `OPERATOR_SETTLEMENT_OPERATOR_NOT_ELIGIBLE` (403) | The Operator is not approved; its balance is unchanged | `status` |
| `OPERATOR_SETTLEMENT_NOT_CANCELLABLE` (409) | Reload; hide Cancel | `status` |
| `OPERATOR_FINANCE_IDEMPOTENCY_KEY_REQUIRED` (400), `OPERATOR_FINANCE_IDEMPOTENCY_CONFLICT` (409) | Send a key; use a new one for a changed request | |
| `OPERATOR_SETTLEMENT_PROVIDER_UNAVAILABLE` (503) | Try again later | |
| `OPERATOR_DESTINATION_DUPLICATE` (409) | The account is already registered | |
| `OPERATOR_FINANCE_CONFLICT`, `…_INVALID_TRANSITION` (409) | Reload and try again | `from`, `to` |
| `…_NOT_FOUND` (404) | Reload the list | |
| `RATE_LIMIT_EXCEEDED` (429), `VALIDATION_ERROR` (422) | Wait; map `errorSources[].path` to fields | |

The full list is in `docs/backend/modules/Part-20/07-ERRORS.md`.

## 6. Admin panel

Every write takes `reason` (10 to 500 characters) in the body. The permission codes are in
`docs/backend/modules/Part-20/06-ROLES-AND-PERMISSIONS.md`. Step-up works as in
[Driver earnings](../21-driver-earnings-and-payouts/README.md#permissions-and-step-up).

### Actions that need a second administrator

These answer 202 with `data.approval` (`approvalId`, `status`, `expiresAt`, `payloadHash`, `replayed`).
Another administrator decides at `POST /admin/approvals/:approvalId/approve` with
`{ "expectedPayloadHash": "…" }`. Hide Approve for the maker. 409 `ADMIN_APPROVAL_STALE` means the data
changed: ask again.

| Action | Call |
|---|---|
| Put an agreement in force | `POST /admin/operator-agreements/:id/submit` |
| Approve a settlement | `POST /admin/operator-settlements/:id/approve` |
| Release a hold | `POST /admin/operators/:operatorId/finance/holds/:holdId/release` |
| Adjust | `POST /admin/operators/:operatorId/finance/adjustments` with `Idempotency-Key` |

`submit` answers 200 with an active agreement when the server does not require an approval.

### Immediate actions

- **Hold:** `{ holdType, reason, amount? | operatorRevenueId?, referenceType?, referenceId? }`.
  `holdType` is `FINANCIAL`, `CONTRACTUAL`, `COMPLIANCE`, `DISPUTE` or `OPERATIONAL`. Without an amount
  and a revenue it blocks every settlement of the Operator; warn before sending.
- **Reject or retry a settlement.** `retry` answers 200 even when nothing changed, so read
  `settlementStatus`. 409 `OPERATOR_SETTLEMENT_NOT_RETRYABLE` carries `status` and `reason`.
- **Verify, reject or suspend a settlement account.**
- **Suspend, activate or terminate an agreement.** `activate` is only for a suspended one.
- **Settlement configuration:** `{ settlementFrequency, settlementDay?, minimumSettlementAmount, automaticSettlement, approvalRequired, effectiveFrom?, reason }`.
  `settlementDay` is 1 (Monday) to 7 for `WEEKLY` and `BIWEEKLY`, 1 to 28 for `MONTHLY`, and left out for
  `DAILY`, `ON_DEMAND` and `CONTRACT_SPECIFIC`.

### Adjustment body

`{ adjustmentType, amount?, operatorRevenueId?, settlementId?, reason, description?, reference? }`.
`amount` is always positive; the type gives the direction.

| Type | Effect | Needs |
|---|---|---|
| `BONUS`, `INCENTIVE`, `COMMERCIAL_CREDIT`, `CORRECTION_CREDIT` | Adds | `amount` |
| `PENALTY`, `DEDUCTION`, `CORRECTION_DEBIT` | Takes | `amount` |
| `REFUND`, `CHARGEBACK` | Takes | `amount`, `operatorRevenueId` |
| `REVENUE_REVERSAL` | Cancels what is left of one revenue | `operatorRevenueId`, no `amount` |
| `SETTLEMENT_REVERSAL` | Returns a completed settlement to the payable | `settlementId`, no `amount` |

### Agreements

`POST /admin/operator-agreements` creates a draft. An agreement in force is never edited:
`POST /:agreementId/versions` creates the next version, which replaces the old one when it is approved.
A past `effectiveFrom` starts at the approval, so older Rides keep their terms.

Required: `operatorId` (create only), `agreementName`, `agreementType`, `revenueModel`,
`platformCommissionType`, `operatorShareType`, `eligibleFareComponents`, `effectiveFrom`, `reason`.
Optional: `platformCommissionValue`, `operatorShareValue`, `fixedServiceFee`, `excludeIncludedTax`
(default `true`), `applicableRideTypes` (empty means all), `effectiveUntil`.

| Field | Values |
|---|---|
| `agreementType` | `COMMISSION_BASED`, `FIXED_FEE`, `REVENUE_SHARE`, `HYBRID`, `CUSTOM` |
| `revenueModel` | `ELIGIBLE_FARE`, or `ELIGIBLE_FARE_LESS_DRIVER_EARNING` (subtracts the Driver earning first) |
| `platformCommissionType` | `PERCENTAGE`, `FIXED`, `NONE`. The value is required unless `NONE` |
| `operatorShareType` | `PERCENTAGE`, `FIXED`, `REMAINDER`. The value is required unless `REMAINDER` |
| `agreementStatus` | `DRAFT`, `PENDING_APPROVAL`, `ACTIVE`, `SUSPENDED`, `EXPIRED`, `TERMINATED` |

### Monitoring

`GET /admin/operators/:operatorId/finance` (`data.finance`) holds `operator`, `summary`, `statement`,
`settlementConfiguration`, `agreements`, `destinations`, `holds`, `adjustments`, `settlements`,
`revenueIssues` and `reconciliationFindings`. Show open issues and findings first: some findings block
the settlements of the Operator until the records agree.
