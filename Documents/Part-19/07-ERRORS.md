# 07 - Errors

Branch on `code`, not on `message`.

## Earnings and policies

| Status | Code | Message |
|---|---|---|
| 404 | `EARNING_NOT_FOUND` | Earning not found. |
| 404 | `EARNING_DRIVER_NOT_FOUND` | Driver profile not found. |
| 409 | `EARNING_INVALID_TRANSITION` | An earning cannot move from <from> to <to>. |
| 409 | `EARNING_OPERATION_CONFLICT` | The earning changed at the same time. Please try again. |
| 409 | `EARNING_NOT_HOLDABLE` | Only an unpaid, unreserved earning can be placed on hold. |
| 409 | `EARNING_NOT_ON_HOLD` | This earning is not on hold. |
| 400 | `EARNING_IDEMPOTENCY_KEY_REQUIRED` | A valid Idempotency-Key header is required. |
| 409 | `EARNING_IDEMPOTENCY_CONFLICT` | This Idempotency-Key was used for a different request. |
| 404 | `EARNING_POLICY_NOT_FOUND` | Earning policy not found. |
| 409 | `EARNING_POLICY_INVALID_TRANSITION` | A policy that is <status> cannot do that. |
| 422 | `EARNING_POLICY_EFFECTIVE_DATE_INVALID` | A policy cannot take effect in the past: earlier Rides keep the policy they had. |
| 403 | `EARNING_POLICY_MANAGEMENT_DISABLED` | Operator earning policies are not enabled. |
| 403 | `EARNING_POLICY_ADMIN_APPROVAL_REQUIRED` | The platform pays this Driver, so an administrator has to activate or deactivate the policy. |
| 422 | `EARNING_ADJUSTMENT_INVALID` | Says what is wrong |
| 422 | `EARNING_POLICY_INVALID` | Says what is wrong |

## Payouts and payout accounts

| Status | Code | Message |
|---|---|---|
| 403 | `PAYOUT_DISABLED` | Driver payouts are not enabled. |
| 403 | `PAYOUT_NOT_PLATFORM_RESPONSIBILITY` | Payouts are not made by the platform for this Driver. |
| 503 | `PAYOUT_PROVIDER_UNAVAILABLE` | No payout provider is available. |
| 403 | `PAYOUT_DRIVER_NOT_ELIGIBLE` | This Driver account cannot request a payout. |
| 404 | `PAYOUT_NOT_FOUND` | Payout not found. |
| 400 | `PAYOUT_IDEMPOTENCY_KEY_REQUIRED` | A valid Idempotency-Key header is required. |
| 409 | `PAYOUT_IDEMPOTENCY_CONFLICT` | This Idempotency-Key was used for a different request. |
| 409 | `PAYOUT_ALREADY_IN_PROGRESS` | You already have a payout in progress. |
| 422 | `PAYOUT_OPERATOR_CONTEXT_REQUIRED` | You have earnings from more than one Operator. Say which one to pay out. |
| 409 | `PAYOUT_INSUFFICIENT_BALANCE` | The available balance does not cover this payout. |
| 422 | `PAYOUT_PARTIAL_NOT_ENABLED` | A payout must cover the whole available balance. |
| 422 | `PAYOUT_BELOW_MINIMUM` | The minimum payout is <minimum>. |
| 422 | `PAYOUT_ABOVE_MAXIMUM` | The maximum payout is <maximum>. |
| 409 | `PAYOUT_INVALID_TRANSITION` | A payout cannot move from <from> to <to>. |
| 409 | `PAYOUT_OPERATION_CONFLICT` | The payout changed at the same time. Please try again. |
| 403 | `PAYOUT_CANCELLATION_DISABLED` | Cancelling a payout is not enabled. |
| 409 | `PAYOUT_NOT_CANCELLABLE` | This payout can no longer be cancelled. |
| 403 | `PAYOUT_OPERATOR_REVIEW_DISABLED` | Operator review of payouts is not enabled. |
| 409 | `PAYOUT_OPERATOR_REVIEW_PENDING` | The Operator has not reviewed this payout yet. |
| 409 | `PAYOUT_NOT_RETRYABLE` | This payout cannot be retried. |
| 409 | `PAYOUT_OVERRIDE_INVALID` | A payout that is <status> cannot be forced to <outcome>. |
| 401 | `PAYOUT_WEBHOOK_INVALID` | The webhook could not be verified. |
| 404 | `PAYOUT_DESTINATION_NOT_FOUND` | Payout destination not found. |
| 422 | `PAYOUT_DESTINATION_REQUIRED` | Add and verify a payout destination first. |
| 409 | `PAYOUT_DESTINATION_NOT_VERIFIED` | The payout destination is not verified. |
| 409 | `PAYOUT_DESTINATION_DUPLICATE` | This account is already registered. |
| 409 | `PAYOUT_DESTINATION_INVALID_TRANSITION` | A destination cannot move from <from> to <to>. |
| 409 | `PAYOUT_DESTINATION_IN_USE` | A payout in progress uses this destination. |

## Why a Ride has no earning (`GET /admin/earnings/issues`)

`DRIVER_MISSING`, `FINAL_FARE_MISSING`, `FINAL_FARE_INVALID`, `CURRENCY_UNSUPPORTED`,
`OPERATOR_CONTEXT_MISSING`, `ASSOCIATION_INVALID`, `POLICY_NOT_FOUND`.
