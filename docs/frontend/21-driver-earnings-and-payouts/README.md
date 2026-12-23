# Part 19 — Driver Earnings & Payouts (Frontend Integration Guide)

Base path: `/api/v1`. All routes need `Authorization: Bearer <accessToken>`. Branch on HTTP status and
`code`, never on `message`. Amounts are strings in EUR; never calculate a balance in the frontend. An
amount can be negative (a debt). Earnings, payouts, summaries and reports use two decimals
(`"12.50"`). Earning policies (and `earningPolicySnapshot` on the Admin earning) are not padded
(`"3"`, `"0.5"`), so format them before showing.

Payouts are controlled by server flags that default to **off**. A 403 with `PAYOUT_DISABLED`,
`PAYOUT_NOT_PLATFORM_RESPONSIBILITY`, `PAYOUT_CANCELLATION_DISABLED`,
`PAYOUT_OPERATOR_REVIEW_DISABLED` or `EARNING_POLICY_MANAGEMENT_DISABLED` means: hide that feature.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Driver app | `GET /driver/earnings/summary` | Balances |
| Driver app | `GET /driver/earnings` | List (`page`, `limit`, `from`, `to`, `status`, `rideReference`, `earningType`) |
| Driver app | `GET /driver/earnings/by-period?period=day` | Totals per `day`, `week` or `month` (Lisbon time) |
| Driver app | `GET /driver/earnings/:earningId` | One earning with its calculation |
| Driver app | `GET, POST /driver/payout-destinations` | Payout accounts |
| Driver app | `POST /driver/payout-destinations/:id/default`, `DELETE /driver/payout-destinations/:id` | Set as default, remove |
| Driver app | `GET, POST /driver/payouts`, `GET /driver/payouts/:id`, `POST /driver/payouts/:id/cancel` | Payouts |
| Operator, Fleet | `GET /operator/driver-earnings`, `/summary`, `/report`, `/:id` | Earnings of the Operator's Rides |
| Operator, Fleet | `GET /operator/driver-payouts`, `/:id`, `POST /:id/review` | Payouts and review |
| Operator owner | `/operator/earning-policies` | Same calls as the Admin policies |
| Admin panel | `/admin/earnings`, `/admin/earning-policies`, `/admin/payouts`, `/admin/payout-destinations` | See section 6 |

### Operator and Fleet Manager access

Fleet Managers need `EARNING_VIEW` (earnings), `PAYOUT_VIEW` (payouts) or `PAYOUT_REVIEW` (review).
A Fleet Manager with several active Operator memberships must send `X-Operator-Id` (400
`RBAC_OPERATOR_SCOPE_REQUIRED`; 400 `RBAC_OPERATOR_SCOPE_CONFLICT` when it disagrees with another
Operator id in the request). Other refusals: 403 `RBAC_PERMISSION_DENIED`,
`RBAC_MEMBERSHIP_INACTIVE`, `RBAC_RESOURCE_FORBIDDEN`.

`POST /operator/driver-payouts/:id/review` takes `{ "decision": "APPROVE" | "REJECT", "reason": "…" }`
(`reason` 10 to 500 characters). Operator earning policies are for the owner only, behind a server
flag; `applicableOperators` is always replaced with the owner's Operator. When the platform pays
Drivers, an Operator can only create drafts: see [Earning policies](#earning-policies).

### Query parameters

| List | Parameters |
|---|---|
| Earnings (Driver, Operator, Admin) | `page`, `limit`, `from`, `to`, `status`, `rideReference`, `earningType`, `driverId`, `operatorId` (a Driver only sees their own, an Operator only their Rides) |
| `/operator/driver-earnings/summary` | `driverId` |
| `/admin/earnings/summary` | `driverId`, `operatorId` |
| Report | `from`, `to` (Admin also `operatorId`) |
| `/driver/earnings/by-period` | `from`, `to`, `period` (`day` default, `week`, `month`); last 90 days by default |
| Payouts | `page`, `limit`, `from`, `to`, `status`, `payoutReference`, `driverId`, `operatorId` |
| `/admin/payout-destinations` | `page`, `limit`, `status`, `driverId` |
| Earning policies | `page`, `limit`, `status`, `policyKey`, `operatorId` |
| `/admin/earnings/issues` | `page`, `limit`, `status` (`OPEN` by default) |
| `/admin/earnings/reconciliation` | `page`, `limit`, `status`, `check` |

`page` starts at 1, `limit` defaults to 20 (maximum 100). `from` after `to` is a 422.

### Response shapes

The envelope is `{ success, statusCode, message, meta?, data? }`; lists have
`meta: { page, limit, total, totalPage }`. `data` holds one of `earnings`, `earning`, `summary`,
`periods`, `report`, `records` (reconciliation), `issues`, `payouts`, `payout`, `destinations`,
`destination`, `policies`, `policy`, `approval`. `DELETE` of a payout account returns `data: null`.
A hold returns `data.earning` with only `id` and `earningStatus`.

| Object | Fields |
|---|---|
| Earning | `id`, `earningReference`, `driverId`, `operatorId`, `rideId`, `rideReference`, `rideCompletedAt`, `grossEligibleAmount`, `platformCommission`, `deductions`, `bonuses`, `tips`, `netEarningAmount`, `adjustmentAmount`, `payableAmount`, `paidAmount`, `reservedAmount`, `outstandingAmount`, `currency`, `earningStatus`, `earningType`, `policyName`, `policyVersion`, `adjustmentReferences`, `calculatedAt`, `availableAt` |
| Earning detail | Also `calculationBreakdown` and `adjustments` (applied ones): `adjustmentReference`, `adjustmentType`, `amount`, `currency`, `description`, `sourceType`, `status`, `createdAt`, `approvedAt` |
| Admin earning detail | Also `payoutResponsibility`, `paymentReference`, `finalFareReference`, `ledgerTransactionId`, `holdReason`, `earningPolicySnapshot`, `history`, `payouts`, and every adjustment with `id`, `reason`, `sourceReference`, `createdBy`, `approvedBy`, `makerCheckerRequestId` |
| `calculationBreakdown` | `finalPayableAmount`, `distanceKm`, `durationMinutes`, `eligibleBase`, `eligibleComponents` (`componentType`, `chargeType`, `amount`), `fixedEarning`, `percentageEarning`, `distanceEarning`, `timeEarning`, `grossEligibleAmount`, `platformCommission`, `deductions`, `cappedAtZero`, `netEarningAmount` |
| Summary | `currency`, `earningCount`, `pendingEarnings`, `availableBalance`, `onHoldEarnings`, `reservedPayoutAmount`, `processingPayoutAmount`, `outstandingPlatformPayable`, `paidEarnings`, `reversedEarnings`, `authorizedAdjustments`, `totalGrossEarnings`, `totalPlatformCommission`, `totalDeductions`, `totalNetEarnings`, `availableByOperator` |
| Period | `periodStart` (`YYYY-MM-DD`, Lisbon), `rides`, `grossEligibleAmount`, `platformCommission`, `deductions`, `netEarningAmount`, `adjustmentAmount`, `payableAmount`, `currency` |
| Report | `from`, `to`, `customerFares` (`totalFinalFares`, `taxIncludedInFares`), `driverEarnings` (a summary), `payouts` (`status`, `count`, `requestedAmount`, `transferredAmount`), `adjustments` (`adjustmentType`, `count`, `amount`), `openReconciliationFindings` |
| Payout | `id`, `payoutReference`, `driverId`, `operatorId`, `requestedAmount`, `approvedAmount` (or `null`), `paidAmount`, `currency`, `payoutMethod`, `payoutDestinationId`, `destination` (`destinationType`, `bankName`, `maskedAccount`, `currency`), `payoutStatus`, `failureCode`, `failureReason`, `providerReference`, `requestedAt`, `approvedAt`, `processedAt`, `completedAt` |
| Payout detail | Also `earnings` (`earningId`, `earningReference`, `rideReference`, `amount`, `status`) |
| Admin payout detail | Also `provider`, `reviewReason`, `operatorReviewRequired`, `operatorReviewedById`, `operatorReviewedAt`, `approvedById`, `attempts`, `history` |
| Payout account | `id`, `destinationType`, `bankName`, `maskedAccount`, `currency`, `accountHolderName`, `verificationStatus`, `verifiedAt`, `statusReason`, `isDefault`, `createdAt`. Admin list adds `driverId`; Admin detail adds `driverId` and `history` |
| Ride without an earning | `id`, `rideId`, `driverId`, `code`, `message`, `status` (`OPEN`, `RESOLVED`), `attempts`, `firstSeenAt`, `lastSeenAt`, `resolvedAt` |
| Reconciliation finding | `id`, `check`, `subjectType`, `subjectId`, `expectedValue`, `actualValue`, `status` (`OPEN`, `RESOLVED`, `ESCALATED`), `occurrences`, `firstSeenAt`, `lastSeenAt`, `resolvedAt`, `escalatedAt` |
| Earning policy | `id`, `policyKey`, `version`, `name`, `description`, `earningType`, `fixedAmount`, `percentageRate`, `perKmRate`, `perMinuteRate`, `commissionType`, `commissionValue`, `fixedDeduction`, `eligibleFareComponents`, `excludeIncludedTax`, `applicableRideTypes`, `applicableOperators`, `applicableContractTypes`, `ownerOperatorId`, `effectiveFrom`, `effectiveUntil`, `currency`, `status` (`DRAFT`, `ACTIVE`, `INACTIVE`, `SUPERSEDED`), `createdById`, `updatedById`, `createdAt`, `updatedAt` |

## 2. Driver balance

| Field | Show as |
|---|---|
| `availableBalance` | Can be paid out now |
| `pendingEarnings` | Not available yet |
| `onHoldEarnings` | Held for review |
| `reservedPayoutAmount` | Held by a payout that was not sent yet |
| `processingPayoutAmount` | Being transferred |
| `paidEarnings` | Paid |

`availableByOperator` (`[{ operatorId, availableBalance }]`) splits the available balance. One payout
covers one Operator. Entries can be zero or negative, so count only the **positive** ones; when there
is more than one, let the Driver choose and send its `operatorId`. An entry can have
`operatorId: null` (no Operator); it cannot be chosen, and can be paid only when it is the single
positive entry left. The list can also include money that an Operator pays, which the platform
refuses to pay out.

Earning statuses: `PENDING`, `PROCESSING` (show as pending), `AVAILABLE`, `ON_HOLD`, `PARTIALLY_PAID`,
`PAID`, `ADJUSTED`, `REVERSED`.

All rides are prepaid; there are no cash earnings to show.

**Changes after an earning exists.** An approved fare adjustment or a customer refund changes the
Driver's earning automatically, as an entry in `adjustments` with `sourceType` `FARE_ADJUSTMENT` or
`REFUND`; refresh the earning and the summary. A full refund reverses it. When the server does not
apply refunds automatically (or the currencies differ) the earning is `ON_HOLD` until an Admin
releases it, and an unsent payout that included it is rejected. Rides that never started have no
earning.

## 3. Payout account

`POST /driver/payout-destinations`

```json
{ "accountHolderName": "Maria Silva", "iban": "PT50000201231234567890154", "bankName": "Banco" }
```

| Field | Rule |
|---|---|
| `accountHolderName` | Required, 2 to 140 characters |
| `iban` | Required; spaces are removed and letters uppercased; checksum validated (a PT IBAN has 25 characters) |
| `bankName` | Optional, 2 to 140 characters |
| `bic` | Optional, 8 or 11 characters |
| `currency` | Optional, only `"EUR"` |

Unknown fields are refused. 201 is the new account; a repeated IBAN is 409
`PAYOUT_DESTINATION_DUPLICATE`. Setting a default needs a `VERIFIED` account (409
`PAYOUT_DESTINATION_NOT_VERIFIED`); removing an account in use is 409 `PAYOUT_DESTINATION_IN_USE`.
The Driver list leaves out removed (`DEACTIVATED`) accounts. `verificationStatus` is
`PENDING_VERIFICATION`, `VERIFIED`, `REJECTED`, `SUSPENDED` or `DEACTIVATED`.

The response holds only `maskedAccount` (`"PT** **** 0154"`); the full IBAN is never returned, so do
not store it. The account starts as `PENDING_VERIFICATION` and can be used once it is `VERIFIED`. Show
`statusReason` when it is `REJECTED` or `SUSPENDED`. An account cannot be edited: add a new one.

## 4. Requesting a payout

`POST /driver/payouts` with header `Idempotency-Key: <uuid>`. Create the key once per tap on the
button, and send the same key again after a network error.

```json
{ "amount": "40.00", "destinationId": "…", "operatorId": "…" }
```

All fields are optional: without them the whole available balance goes to the default account.
201 is a new payout; 200 is a replay of the same request.

| `payoutStatus` | Show |
|---|---|
| `REQUESTED`, `PENDING_REVIEW` | Waiting for approval; can be cancelled when enabled |
| `APPROVED` | On its way; can still be cancelled when enabled |
| `PROCESSING` | On its way |
| `SUCCEEDED` | Paid |
| `FAILED` | Not paid; the money is back in the balance |
| `REJECTED`, `CANCELLED` | Not paid; the money is back in the balance |
| `REQUIRES_REVIEW` | Being checked. **Do not show it as failed** and do not offer a new payout for this money |

The transfer happens in the background: refresh `GET /driver/payouts/:payoutId`, or react to the
notification.

## 5. Errors to handle

Values named in the last column arrive in `errorSources`, one entry each: `path` is the name,
`message` the value as a string (`{ "path": "available", "message": "12.50" }`).

| Code | Action | Values |
|---|---|---|
| `PAYOUT_DESTINATION_REQUIRED`, `PAYOUT_DESTINATION_NOT_VERIFIED` (409 or 422) | Open the payout accounts screen | `status` |
| `PAYOUT_INSUFFICIENT_BALANCE` (409), `PAYOUT_PARTIAL_NOT_ENABLED` (422) | Show the available amount | `available` |
| `PAYOUT_BELOW_MINIMUM`, `PAYOUT_ABOVE_MAXIMUM` (422) | Show the limit | `minimum`, `maximum` |
| `PAYOUT_ALREADY_IN_PROGRESS` (409) | Link to the open payout | |
| `PAYOUT_OPERATOR_CONTEXT_REQUIRED` (422) | Ask which Operator | `operatorIds` (one entry per Operator) |
| `PAYOUT_DRIVER_NOT_ELIGIBLE` (403) | Explain that the account cannot request payouts | `accountStatus` |
| `PAYOUT_IDEMPOTENCY_KEY_REQUIRED` (400) | Send `Idempotency-Key` | |
| `PAYOUT_IDEMPOTENCY_CONFLICT` (409) | Use a new key for a changed request | |
| `PAYOUT_NOT_CANCELLABLE` (409), `PAYOUT_CANCELLATION_DISABLED` (403) | Reload; hide Cancel | `status` |
| `PAYOUT_PROVIDER_UNAVAILABLE` (503) | Try again later | |
| `PAYOUT_OPERATION_CONFLICT`, `EARNING_OPERATION_CONFLICT`, `PAYOUT_INVALID_TRANSITION`, `PAYOUT_DESTINATION_INVALID_TRANSITION` (409) | Reload and try again | `from`, `to` on the last two |
| `EARNING_INVALID_TRANSITION` (409) | Reload | `from`, `to` |
| `PAYOUT_OPERATOR_REVIEW_PENDING` (409) | Admin: wait for the Operator | |
| `PAYOUT_NOT_RETRYABLE`, `PAYOUT_OVERRIDE_INVALID` (409) | Admin: see section 6 | `status`, `reason`, `outcome` |
| `EARNING_NOT_HOLDABLE`, `EARNING_NOT_ON_HOLD`, `EARNING_IDEMPOTENCY_CONFLICT` | Reload | |
| `EARNING_ADJUSTMENT_INVALID` (422), `EARNING_IDEMPOTENCY_KEY_REQUIRED` | Fix the request | |
| `EARNING_POLICY_INVALID` (422), `EARNING_POLICY_INVALID_TRANSITION`, `EARNING_POLICY_EFFECTIVE_DATE_INVALID` (422) | Fix the policy | |
| `EARNING_POLICY_ADMIN_APPROVAL_REQUIRED` (403) | Operator panel: hide activate/deactivate and say an Admin does it | |
| `PAYOUT_NOT_FOUND`, `PAYOUT_DESTINATION_NOT_FOUND`, `EARNING_NOT_FOUND`, `EARNING_DRIVER_NOT_FOUND`, `EARNING_POLICY_NOT_FOUND` (404) | Reload the list | |
| `RATE_LIMIT_EXCEEDED` (429) | `POST` payouts and payout accounts allow 60 a minute | |
| `VALIDATION_ERROR` (422) | Map `errorSources[].path` to fields | |

The full list is in `docs/backend/modules/Part-19/07-ERRORS.md`.

## 6. Admin panel

### Permissions and step-up

| Calls | Permission | Step-up scope |
|---|---|---|
| `GET /admin/earnings…` (list, summary, report, issues, reconciliation, one) | `admin:earning:view` | None |
| Hold | `admin:earning:hold` | `FINANCIAL_ADJUSTMENT` |
| Release | `admin:earning:release` | `PAYOUT_SETTLEMENT_APPROVAL` |
| Adjust | `admin:financial-adjustment:create` (checker: `admin:financial-adjustment:approve`) | `FINANCIAL_ADJUSTMENT` |
| `GET` policies | `admin:earning-policy:view` | None |
| Policy create, version, activate, deactivate | `admin:earning-policy:manage` | `FINANCIAL_ADJUSTMENT` |
| `GET` payouts and payout accounts | `admin:payout:view` | None |
| Approve, reject, retry, override a payout | `admin:payout:approve`, `:reject`, `:retry`, `:override` | `PAYOUT_SETTLEMENT_APPROVAL` |
| Verify, reject, suspend a payout account | `admin:payout-destination:verify` | `PAYOUT_SETTLEMENT_APPROVAL` |
| `GET /admin/approvals` | `admin:approval:view` | None |

Approving or rejecting an approval needs the permission of the action itself (the same code for
release, approve and override, held by a different person) and the action's step-up scope.

Get the token from [`POST /api/v1/auth/step-up`](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)
and send it as `X-Step-Up-Token`. It is needed only while the server enforces step-up; then a missing
or wrong token is 403 `AUTH_STEP_UP_REQUIRED` or `AUTH_STEP_UP_INVALID`.

### Request bodies

`reason` (10 to 500 characters) is required to hold, release, adjust, approve, reject, retry and
override, and to verify, reject or suspend a payout account. Earning policy bodies refuse unknown
fields, so do **not** send `reason` there; activate and deactivate take no body.

### Actions that need a second administrator

These answer 202 with `data.approval` and take effect only after **another** administrator approves:

| Action | Call |
|---|---|
| Release a hold | `POST /admin/earnings/:id/release` |
| Adjust an earning | `POST /admin/earnings/:id/adjust` with `Idempotency-Key` (1 to 128 characters) |
| Approve a payout | `POST /admin/payouts/:id/approve` |
| Settle an uncertain or returned payout | `POST /admin/payouts/:id/override` |

- Adjust body: `{ adjustmentType, amount, reason, description?, sourceReference? }`.
  `adjustmentType` is `BONUS`, `INCENTIVE`, `CORRECTION_CREDIT`, `CORRECTION_DEBIT`, `PENALTY`,
  `DEDUCTION` or `REVERSAL`. `amount` is positive with up to two decimals; omit it for `REVERSAL`.
  `description` up to 1000 characters, `sourceReference` up to 128.
- Override body: `{ outcome, reason, evidenceReference }`. `outcome` is `SUCCEEDED` or `FAILED`.
  Allowed on a `REQUIRES_REVIEW` payout (either outcome), or `SUCCEEDED` to `FAILED`.
  `evidenceReference` is 3 to 128 letters, digits or `. _ : / -`.
- `data.approval` is `{ approvalId, status, expiresAt, payloadHash, replayed }` (adjust adds
  `adjustmentId`, `adjustmentReference`).
- The second administrator calls `POST /admin/approvals/:approvalId/approve` with
  `{ "expectedPayloadHash": "…", "note": "…" }` (`note` optional, 3 to 500). Reject takes
  `{ "note": "…" }`; cancel takes `{ "reason": "…" }`. Hide Approve for the maker.
  `ADMIN_APPROVAL_STALE` means the data changed: request again.

### Immediate actions

Hold an earning; reject or retry a payout; verify, reject or suspend a payout account.

`retry` answers 200 with `data.payout` **even when nothing changed**, so read `payoutStatus`:

- `REQUIRES_REVIEW`: the server asks the provider first. A final answer settles the payout. If the
  provider never received it, it is sent again, or refused with 409 `PAYOUT_NOT_RETRYABLE` and
  `reason` `DRIVER_ACCOUNT_<status>`, `DESTINATION_<status>` or
  `EARNING_CHANGED_AFTER_RESERVATION`. No answer yet leaves it unchanged.
- `FAILED`: the money is reserved again (this can be 409 `PAYOUT_INSUFFICIENT_BALANCE`) and the
  payout is sent. A Driver or account problem leaves it in `PENDING_REVIEW`.
- A returned transfer (`failureCode: TRANSFER_RETURNED`) and any other status: 409
  `PAYOUT_NOT_RETRYABLE`.

Retry can also answer 403 `PAYOUT_DISABLED` or 503 `PAYOUT_PROVIDER_UNAVAILABLE`.

Monitoring: `GET /admin/earnings/issues` (Rides without an earning), `/admin/earnings/reconciliation`
(findings; look at `status=ESCALATED` first) and `/admin/earnings/report` (operational totals, not
accounting figures). `check` is `MISSING_LEDGER_POSTING`, `LEDGER_AMOUNT_MISMATCH`,
`PAYABLE_BALANCE_MISMATCH`, `ADJUSTMENT_MISMATCH`, `PAYOUT_LEDGER_MISMATCH`, `STALE_RESERVATION`,
`UNCERTAIN_PAYOUT` or `REFUND_REVIEW_REQUIRED`.

### Earning policies

**Operator policies.** Unless the server is set so that Operators pay their own Drivers, an Operator
owner's `activate` and `deactivate` answer 403 `EARNING_POLICY_ADMIN_APPROVAL_REQUIRED`. The Operator
drafts the policy; an Admin activates or deactivates it from the Admin panel.

`POST /admin/earning-policies` creates a draft; `/activate` makes it live. A live policy is never
edited: `POST /:policyId/versions` creates the next version, which replaces the old one from its
`effectiveFrom`. A past `effectiveFrom` is moved to the activation time. Activation is refused (422
`EARNING_POLICY_EFFECTIVE_DATE_INVALID`) only when `effectiveUntil` has already passed.

Required: `name` (3 to 120 characters), `earningType`, `commissionType`, `effectiveFrom`. Optional:
`description` (up to 1000), the rates below, `commissionValue` and `fixedDeduction` (default 0),
`excludeIncludedTax` (default `true`), `applicableRideTypes`, `applicableOperators`,
`applicableContractTypes`, `effectiveUntil`, `currency` (only `EUR`).

| `earningType` | Required |
|---|---|
| `FIXED` | `fixedAmount` |
| `PERCENTAGE` | `percentageRate` (0-100), `eligibleFareComponents` |
| `DISTANCE_BASED` | `perKmRate` |
| `TIME_BASED` | `perMinuteRate` |
| `HYBRID` | At least two of the above rates |

`commissionType` is `NONE`, `FIXED` or `PERCENTAGE` with `commissionValue`. Empty `applicable…` lists
mean "applies to all".

`eligibleFareComponents` is required whenever `percentageRate` is set. Values: `BASE_FARE`,
`DISTANCE_FARE`, `TIME_FARE`, `MINIMUM_FARE_ADJUSTMENT`, `WAITING_CHARGE`, `ADDITIONAL_CHARGE`,
`SURGE_ADJUSTMENT`, `DISCOUNT`, `TAX`, `BOOKING_FEE`, `AIRPORT_SURCHARGE`, `SPECIAL_SERVICE_FEE`,
`ADDITIONAL_STOP`, `TOLL`, `ZONE_SURCHARGE`, `OTHER`.
