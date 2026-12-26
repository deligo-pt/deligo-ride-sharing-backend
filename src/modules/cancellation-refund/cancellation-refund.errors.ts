/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const CancellationRefundErrors = {
  idempotencyKeyRequired: () =>
    error(400, 'REFUND_IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required.'),
  idempotencyConflict: () =>
    error(
      409,
      'REFUND_IDEMPOTENCY_CONFLICT',
      'This Idempotency-Key was used for a different request.',
    ),
  conflict: () =>
    error(
      409,
      'CANCELLATION_REFUND_CONFLICT',
      'The record changed at the same time. Please try again.',
    ),

  rideNotFound: () => error(404, 'CANCELLATION_RIDE_NOT_FOUND', 'Ride not found.'),
  cancellationNotFound: () => error(404, 'CANCELLATION_NOT_FOUND', 'Cancellation not found.'),
  reasonInvalid: () =>
    error(422, 'CANCELLATION_REASON_INVALID', 'This cancellation reason is not available.'),
  reasonExplanationRequired: () =>
    error(422, 'CANCELLATION_REASON_EXPLANATION_REQUIRED', 'Please explain the reason.'),
  notAllowedByPolicy: () =>
    error(
      409,
      'CANCELLATION_NOT_ALLOWED_BY_POLICY',
      'The cancellation policy does not allow this cancellation.',
    ),
  notAwaitingReview: () =>
    error(409, 'CANCELLATION_NOT_AWAITING_REVIEW', 'This cancellation is not waiting for review.'),
  selfReview: () =>
    error(403, 'CANCELLATION_SELF_REVIEW_FORBIDDEN', 'Another administrator must review this.'),
  feeNotFound: () =>
    error(404, 'CANCELLATION_FEE_NOT_FOUND', 'This cancellation has no fee to adjust.'),
  feeAdjustmentInvalid: () =>
    error(
      422,
      'CANCELLATION_FEE_ADJUSTMENT_INVALID',
      'A fee can only be reduced, and never below zero.',
    ),

  policyNotFound: () => error(404, 'CANCELLATION_POLICY_NOT_FOUND', 'Policy not found.'),
  policyInvalid: (message: string) => error(422, 'CANCELLATION_POLICY_INVALID', message),
  policyActive: () =>
    error(409, 'CANCELLATION_POLICY_ALREADY_ACTIVE', 'This policy version is already active.'),
  policyInactive: () =>
    error(409, 'CANCELLATION_POLICY_NOT_ACTIVE', 'This policy version is not active.'),

  noShowDisabled: () => error(403, 'NO_SHOW_DISABLED', 'No-show reports are not enabled.'),
  noShowPolicyMissing: () =>
    error(409, 'NO_SHOW_POLICY_MISSING', 'No approved no-show policy applies to this ride.'),
  noShowStatusInvalid: (status: string) =>
    error(409, 'NO_SHOW_RIDE_STATUS_INVALID', `A no-show cannot be reported in status ${status}.`, {
      status,
    }),
  noShowWaiting: (remaining: number) =>
    error(409, 'NO_SHOW_WAITING_PERIOD_ACTIVE', 'The waiting period has not finished yet.', {
      remaining,
    }),
  noShowEvidenceMissing: () =>
    error(
      422,
      'NO_SHOW_EVIDENCE_MISSING',
      'The arrival at the pickup point was not verified by location tracking.',
    ),
  noShowDriverArrived: () =>
    error(409, 'NO_SHOW_DRIVER_AT_PICKUP', 'The driver is at the pickup point.'),
  noShowNotFound: () => error(404, 'NO_SHOW_NOT_FOUND', 'No-show report not found.'),
  noShowReviewed: () => error(409, 'NO_SHOW_ALREADY_REVIEWED', 'This report was already reviewed.'),

  refundNotFound: () => error(404, 'REFUND_NOT_FOUND', 'Refund not found.'),
  refundNotEligible: (reason: string) =>
    error(409, 'REFUND_NOT_ELIGIBLE', 'This ride has nothing that can be refunded.', { reason }),
  refundExceedsAvailable: (available: string) =>
    error(422, 'REFUND_EXCEEDS_REFUNDABLE', 'The amount is higher than what can be refunded.', {
      available,
    }),
  partialUnsupported: () =>
    error(
      422,
      'REFUND_PARTIAL_UNSUPPORTED',
      'The payment provider can only refund the whole payment.',
    ),
  refundMethodUnsupported: () =>
    error(422, 'REFUND_METHOD_UNSUPPORTED', 'This refund method is not available for this ride.'),
  refundRequestOpen: () =>
    error(409, 'REFUND_REQUEST_ALREADY_OPEN', 'A refund request for this ride is already open.'),
  refundTransition: (from: string, to: string) =>
    error(409, 'REFUND_INVALID_TRANSITION', `A refund cannot move from ${from} to ${to}.`, {
      from,
      to,
    }),
  refundNotAwaitingApproval: () =>
    error(409, 'REFUND_NOT_AWAITING_APPROVAL', 'This refund is not waiting for approval.'),

  disputeNotFound: () => error(404, 'REFUND_DISPUTE_NOT_FOUND', 'Dispute not found.'),
  disputeOpen: () => error(409, 'REFUND_DISPUTE_ALREADY_OPEN', 'You already have an open dispute.'),
  disputeResolved: () =>
    error(409, 'REFUND_DISPUTE_ALREADY_RESOLVED', 'This dispute was already resolved.'),
  disputeTypeInvalid: () =>
    error(422, 'REFUND_DISPUTE_TYPE_INVALID', 'This cannot be disputed here.'),
  disputeDecisionInvalid: (message: string) =>
    error(422, 'REFUND_DISPUTE_DECISION_INVALID', message),
};
