# 07 - Errors

Branch on `code`, not on `message`. A body or query that fails validation is a 422 `VALIDATION_ERROR`.

## Agreements, revenue, adjustments and holds

| Status | Code | Message |
|---|---|---|
| 404 | `OPERATOR_FINANCE_OPERATOR_NOT_FOUND` | Operator not found. |
| 400 | `OPERATOR_FINANCE_IDEMPOTENCY_KEY_REQUIRED` | A valid Idempotency-Key header is required. |
| 409 | `OPERATOR_FINANCE_IDEMPOTENCY_CONFLICT` | This Idempotency-Key was used for a different request. |
| 409 | `OPERATOR_FINANCE_CONFLICT` | The record changed at the same time. Please try again. |
| 404 | `OPERATOR_AGREEMENT_NOT_FOUND` | Agreement not found. |
| 409 | `OPERATOR_AGREEMENT_INVALID_TRANSITION` | An agreement cannot move from <from> to <to>. |
| 409 | `OPERATOR_AGREEMENT_OVERLAP` | Another agreement already applies to this Operator in that period. |
| 422 | `OPERATOR_AGREEMENT_DATES_INVALID` | The effective dates are not valid. |
| 404 | `OPERATOR_REVENUE_NOT_FOUND` | Revenue record not found. |
| 409 | `OPERATOR_REVENUE_INVALID_TRANSITION` | Revenue cannot move from <from> to <to>. |
| 422 | `OPERATOR_ADJUSTMENT_INVALID` | Says what is wrong |
| 422 | `OPERATOR_CHARGEBACK_INVALID` | Says what is wrong |
| 404 | `OPERATOR_HOLD_NOT_FOUND` | Hold not found. |
| 409 | `OPERATOR_HOLD_NOT_ALLOWED` | This revenue cannot be put on hold: it is settled, reversed or reserved by a settlement. |
| 409 | `OPERATOR_HOLD_ALREADY_RELEASED` | This hold was released. |

## Settlements and settlement accounts

| Status | Code | Message |
|---|---|---|
| 403 | `OPERATOR_SETTLEMENT_DISABLED` | Operator settlements are not enabled. |
| 403 | `OPERATOR_SETTLEMENT_SELF_SERVICE_DISABLED` | Operators cannot request or cancel settlements themselves. |
| 403 | `OPERATOR_PAYABLE_NOT_RECOGNISED` | The platform has not confirmed that it owes Operator revenue. |
| 503 | `OPERATOR_SETTLEMENT_PROVIDER_UNAVAILABLE` | No settlement provider is available. |
| 403 | `OPERATOR_SETTLEMENT_OPERATOR_NOT_ELIGIBLE` | This Operator cannot be settled now. What it is owed is unchanged. |
| 404 | `OPERATOR_SETTLEMENT_NOT_FOUND` | Settlement not found. |
| 409 | `OPERATOR_SETTLEMENT_INVALID_TRANSITION` | A settlement cannot move from <from> to <to>. |
| 409 | `OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS` | A settlement of this Operator is still in progress. |
| 409 | `OPERATOR_SETTLEMENT_ON_HOLD` | A financial hold blocks this settlement. |
| 409 | `OPERATOR_SETTLEMENT_RECONCILIATION_REQUIRED` | The financial records of this Operator must be reconciled first. |
| 409 | `OPERATOR_SETTLEMENT_AGREEMENT_NOT_VALID` | The agreement behind some of this revenue is suspended. |
| 409 | `OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE` | The available payable does not cover this settlement. |
| 422 | `OPERATOR_SETTLEMENT_PARTIAL_NOT_ENABLED` | A settlement must cover the whole available payable. |
| 422 | `OPERATOR_SETTLEMENT_BELOW_MINIMUM` | The minimum settlement is <minimum>. |
| 422 | `OPERATOR_SETTLEMENT_CONFIGURATION_REQUIRED` | No settlement configuration applies to this Operator. |
| 409 | `OPERATOR_SETTLEMENT_NOT_CANCELLABLE` | It can no longer be cancelled. |
| 409 | `OPERATOR_SETTLEMENT_NOT_APPROVABLE` | The settlement no longer matches the financial records. Reject it. |
| 409 | `OPERATOR_SETTLEMENT_NOT_RETRYABLE` | This settlement cannot be retried. |
| 401 | `OPERATOR_SETTLEMENT_WEBHOOK_INVALID` | The webhook could not be verified. |
| 404 | `OPERATOR_DESTINATION_NOT_FOUND` | Settlement destination not found. |
| 422 | `OPERATOR_DESTINATION_REQUIRED` | Add and verify a settlement destination first. |
| 409 | `OPERATOR_DESTINATION_NOT_VERIFIED` | The settlement destination is not verified. |
| 409 | `OPERATOR_DESTINATION_DUPLICATE` | This account is already registered. |
| 409 | `OPERATOR_DESTINATION_INVALID_TRANSITION` | A destination cannot move from <from> to <to>. |
| 409 | `OPERATOR_DESTINATION_IN_USE` | A settlement in progress uses this destination. |

`OPERATOR_SETTLEMENT_NOT_APPROVABLE`, `..._NOT_RETRYABLE`, `..._INSUFFICIENT_BALANCE`,
`..._PARTIAL_NOT_ENABLED` and `..._BELOW_MINIMUM` name the reason or the amount in `errorSources`. An
approval whose subject changed answers 409 `ADMIN_APPROVAL_STALE`.

## Why a Ride has no revenue

`revenueIssues` of `GET /admin/operators/:operatorId/finance` lists the open ones:

`DRIVER_MISSING`, `OPERATOR_MISSING`, `ASSOCIATION_INVALID`, `FINAL_FARE_MISSING`,
`FINAL_FARE_INVALID`, `CURRENCY_UNSUPPORTED`, `PAYMENT_MISSING`, `PAYMENT_INVALID`,
`DRIVER_EARNING_MISSING`, `DRIVER_EARNING_INVALID`, `AGREEMENT_NOT_FOUND`, `AGREEMENT_SUSPENDED`,
`AGREEMENT_AMBIGUOUS`, `ALLOCATION_INVALID`.
