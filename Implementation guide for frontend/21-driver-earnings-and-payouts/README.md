# Part 19 — Driver Earnings & Payouts (Frontend Integration Guide)

Base path: `/api/v1`. All routes need `Authorization: Bearer <accessToken>`. Branch on HTTP status and
`code`, never on `message`. Amounts are strings with two decimals (`"12.50"`) in EUR; never calculate a
balance in the frontend. An amount can be negative (a debt).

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

Fleet Managers need `EARNING_VIEW`, `PAYOUT_VIEW` or `PAYOUT_REVIEW`.

## 2. Driver balance

| Field | Show as |
|---|---|
| `availableBalance` | Can be paid out now |
| `pendingEarnings` | Not available yet |
| `onHoldEarnings` | Held for review |
| `reservedPayoutAmount` | Held by a payout that was not sent yet |
| `processingPayoutAmount` | Being transferred |
| `paidEarnings` | Paid |

`availableByOperator` splits the available balance. One payout covers one Operator: when the list has
more than one entry, let the Driver choose and send its `operatorId`.

Earning statuses: `PENDING`, `PROCESSING` (show as pending), `AVAILABLE`, `ON_HOLD`, `PARTIALLY_PAID`,
`PAID`, `ADJUSTED`, `REVERSED`.

## 3. Payout account

`POST /driver/payout-destinations`

```json
{ "accountHolderName": "Maria Silva", "iban": "PT50000201231234567890154", "bankName": "Banco" }
```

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
| `APPROVED`, `PROCESSING` | On its way |
| `SUCCEEDED` | Paid |
| `FAILED` | Not paid; the money is back in the balance |
| `REJECTED`, `CANCELLED` | Not paid; the money is back in the balance |
| `REQUIRES_REVIEW` | Being checked. **Do not show it as failed** and do not offer a new payout for this money |

The transfer happens in the background: refresh `GET /driver/payouts/:payoutId`, or react to the
notification.

## 5. Errors to handle

| Code | Action |
|---|---|
| `PAYOUT_DESTINATION_REQUIRED`, `PAYOUT_DESTINATION_NOT_VERIFIED` | Open the payout accounts screen |
| `PAYOUT_INSUFFICIENT_BALANCE`, `PAYOUT_PARTIAL_NOT_ENABLED` | Show `available` from the error details |
| `PAYOUT_BELOW_MINIMUM`, `PAYOUT_ABOVE_MAXIMUM` | Show the limit from the error details |
| `PAYOUT_ALREADY_IN_PROGRESS` | Link to the open payout |
| `PAYOUT_OPERATOR_CONTEXT_REQUIRED` | Ask which Operator |
| `PAYOUT_IDEMPOTENCY_CONFLICT` | Use a new key for a changed request |
| `PAYOUT_OPERATION_CONFLICT`, `EARNING_OPERATION_CONFLICT` | Reload and try again |

The full list is in `Documents/Part-19/07-ERRORS.md`.

## 6. Admin panel

Every action needs a `reason` of 10 to 500 characters. These four answer 202 with `data.approval`
(`approvalId`, `payloadHash`) and take effect only after **another** administrator approves:

| Action | Call |
|---|---|
| Release a hold | `POST /admin/earnings/:id/release` |
| Adjust an earning | `POST /admin/earnings/:id/adjust` with `Idempotency-Key` and `{ adjustmentType, amount, reason }` (no `amount` for `REVERSAL`) |
| Approve a payout | `POST /admin/payouts/:id/approve` |
| Settle an uncertain or returned payout | `POST /admin/payouts/:id/override` with `{ outcome, reason, evidenceReference }` |

The second administrator calls `POST /admin/approvals/:approvalId/approve` with
`{ "expectedPayloadHash": "…" }`. Hide that button for the maker.

Immediate actions: hold an earning; reject or retry a payout; verify, reject or suspend a payout
account. `retry` works on a failed or uncertain payout, except when the bank returned the transfer
(`failureCode: TRANSFER_RETURNED`). A 409 `PAYOUT_NOT_RETRYABLE` can carry a `reason` in its details:
the Driver is not active, the account is not verified, or the earnings changed.

Monitoring: `GET /admin/earnings/issues` (Rides without an earning), `/admin/earnings/reconciliation`
(findings; look at `status=ESCALATED` first) and `/admin/earnings/report` (operational totals, not accounting figures).

### Earning policies

`POST /admin/earning-policies` creates a draft; `/activate` makes it live. A live policy is never
edited: `POST /:policyId/versions` creates the next version, which replaces the old one from its
`effectiveFrom`. That date cannot be in the past when it is activated.

| `earningType` | Required |
|---|---|
| `FIXED` | `fixedAmount` |
| `PERCENTAGE` | `percentageRate` (0-100), `eligibleFareComponents` |
| `DISTANCE_BASED` | `perKmRate` |
| `TIME_BASED` | `perMinuteRate` |
| `HYBRID` | Any of the above, combined |

`commissionType` is `NONE`, `FIXED` or `PERCENTAGE` with `commissionValue`. Empty `applicable…` lists
mean "applies to all".
