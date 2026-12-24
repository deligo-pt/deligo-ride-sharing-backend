# 07 - Errors

Branch on `code`, not on `message`. A body or query that fails validation is a 422 `VALIDATION_ERROR`.

## Cancellations, fees and policies

| Status | Code | Message |
|---|---|---|
| 409 | `CANCELLATION_REFUND_CONFLICT` | The record changed at the same time. Please try again. |
| 404 | `CANCELLATION_RIDE_NOT_FOUND` | Ride not found. |
| 404 | `CANCELLATION_NOT_FOUND` | Cancellation not found. |
| 422 | `CANCELLATION_REASON_INVALID` | This cancellation reason is not available. |
| 422 | `CANCELLATION_REASON_EXPLANATION_REQUIRED` | Please explain the reason. |
| 409 | `CANCELLATION_NOT_ALLOWED_BY_POLICY` | The cancellation policy does not allow this cancellation. |
| 409 | `CANCELLATION_NOT_AWAITING_REVIEW` | This cancellation is not waiting for review. |
| 403 | `CANCELLATION_SELF_REVIEW_FORBIDDEN` | Another administrator must review this. |
| 404 | `CANCELLATION_FEE_NOT_FOUND` | This cancellation has no fee to adjust. |
| 422 | `CANCELLATION_FEE_ADJUSTMENT_INVALID` | A fee can only be reduced, and never below zero. |
| 404 | `CANCELLATION_POLICY_NOT_FOUND` | Policy not found. |
| 422 | `CANCELLATION_POLICY_INVALID` | Says what is wrong |
| 409 | `CANCELLATION_POLICY_ALREADY_ACTIVE` | This policy version is already active. |
| 409 | `CANCELLATION_POLICY_NOT_ACTIVE` | This policy version is not active. |

## No-shows

| Status | Code | Message |
|---|---|---|
| 403 | `NO_SHOW_DISABLED` | No-show reports are not enabled. |
| 409 | `NO_SHOW_POLICY_MISSING` | No approved no-show policy applies to this ride. |
| 409 | `NO_SHOW_RIDE_STATUS_INVALID` | A no-show cannot be reported in status <status>. |
| 409 | `NO_SHOW_WAITING_PERIOD_ACTIVE` | The waiting period has not finished yet. |
| 422 | `NO_SHOW_EVIDENCE_MISSING` | The arrival at the pickup point was not verified by location tracking. |
| 409 | `NO_SHOW_DRIVER_AT_PICKUP` | The driver is at the pickup point. |
| 404 | `NO_SHOW_NOT_FOUND` | No-show report not found. |
| 409 | `NO_SHOW_ALREADY_REVIEWED` | This report was already reviewed. |

## Refunds and disputes

| Status | Code | Message |
|---|---|---|
| 400 | `REFUND_IDEMPOTENCY_KEY_REQUIRED` | A valid Idempotency-Key header is required. |
| 409 | `REFUND_IDEMPOTENCY_CONFLICT` | This Idempotency-Key was used for a different request. |
| 404 | `REFUND_NOT_FOUND` | Refund not found. |
| 409 | `REFUND_NOT_ELIGIBLE` | This ride has nothing that can be refunded. |
| 422 | `REFUND_EXCEEDS_REFUNDABLE` | The amount is higher than what can be refunded. |
| 422 | `REFUND_PARTIAL_UNSUPPORTED` | The payment provider can only refund the whole payment. |
| 422 | `REFUND_METHOD_UNSUPPORTED` | This refund method is not available for this ride. |
| 409 | `REFUND_REQUEST_ALREADY_OPEN` | A refund request for this ride is already open. |
| 409 | `REFUND_INVALID_TRANSITION` | A refund cannot move from <from> to <to>. |
| 409 | `REFUND_NOT_AWAITING_APPROVAL` | This refund is not waiting for approval. |
| 404 | `REFUND_DISPUTE_NOT_FOUND` | Dispute not found. |
| 409 | `REFUND_DISPUTE_ALREADY_OPEN` | You already have an open dispute. |
| 409 | `REFUND_DISPUTE_ALREADY_RESOLVED` | This dispute was already resolved. |
| 422 | `REFUND_DISPUTE_TYPE_INVALID` | This cannot be disputed here. |
| 422 | `REFUND_DISPUTE_DECISION_INVALID` | Says what is wrong |

Values arrive in `errorSources`: `remaining` seconds for `NO_SHOW_WAITING_PERIOD_ACTIVE`, `available` for
`REFUND_EXCEEDS_REFUNDABLE`, and `reason` for `REFUND_NOT_ELIGIBLE`: `RIDE_NOT_ENDED`,
`COMPLETED_RIDE_NOT_ENABLED`, `POLICY_NOT_REFUNDABLE`, `PAYMENT_NOT_CAPTURED`, `PAYMENT_UNCERTAIN` or
`NOTHING_LEFT`.

Part 13 still answers `RIDE_ALREADY_COMPLETED` and `RIDE_CANCELLATION_NOT_ALLOWED`. An approval whose
refund changed answers 409 `ADMIN_APPROVAL_STALE`; a decision by the maker answers 403
`ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN`. A Driver who does not hold the Ride gets 403
`RIDE_DRIVER_NOT_ASSIGNED`.
