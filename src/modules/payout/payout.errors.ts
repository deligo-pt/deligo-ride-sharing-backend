/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const PayoutErrors = {
  disabled: () => error(403, 'PAYOUT_DISABLED', 'Driver payouts are not enabled.'),
  responsibilityUnconfirmed: () =>
    error(
      403,
      'PAYOUT_NOT_PLATFORM_RESPONSIBILITY',
      'Payouts are not made by the platform for this Driver.',
    ),
  providerUnavailable: () =>
    error(503, 'PAYOUT_PROVIDER_UNAVAILABLE', 'No payout provider is available.'),
  driverNotEligible: (accountStatus: string) =>
    error(403, 'PAYOUT_DRIVER_NOT_ELIGIBLE', 'This Driver account cannot request a payout.', {
      accountStatus,
    }),
  notFound: () => error(404, 'PAYOUT_NOT_FOUND', 'Payout not found.'),
  idempotencyKeyRequired: () =>
    error(400, 'PAYOUT_IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required.'),
  idempotencyConflict: () =>
    error(
      409,
      'PAYOUT_IDEMPOTENCY_CONFLICT',
      'This Idempotency-Key was used for a different request.',
    ),
  tooManyOpen: () =>
    error(409, 'PAYOUT_ALREADY_IN_PROGRESS', 'You already have a payout in progress.'),
  operatorContextRequired: (operatorIds: Array<string | null>) =>
    error(
      422,
      'PAYOUT_OPERATOR_CONTEXT_REQUIRED',
      'You have earnings from more than one Operator. Say which one to pay out.',
      { operatorIds },
    ),
  insufficientBalance: (available: string) =>
    error(409, 'PAYOUT_INSUFFICIENT_BALANCE', 'The available balance does not cover this payout.', {
      available,
    }),
  partialDisabled: (available: string) =>
    error(422, 'PAYOUT_PARTIAL_NOT_ENABLED', 'A payout must cover the whole available balance.', {
      available,
    }),
  belowMinimum: (minimum: string) =>
    error(422, 'PAYOUT_BELOW_MINIMUM', `The minimum payout is ${minimum}.`, { minimum }),
  aboveMaximum: (maximum: string) =>
    error(422, 'PAYOUT_ABOVE_MAXIMUM', `The maximum payout is ${maximum}.`, { maximum }),
  invalidTransition: (from: string, to: string) =>
    error(409, 'PAYOUT_INVALID_TRANSITION', `A payout cannot move from ${from} to ${to}.`, {
      from,
      to,
    }),
  conflict: () =>
    error(
      409,
      'PAYOUT_OPERATION_CONFLICT',
      'The payout changed at the same time. Please try again.',
    ),
  cancellationDisabled: () =>
    error(403, 'PAYOUT_CANCELLATION_DISABLED', 'Cancelling a payout is not enabled.'),
  notCancellable: (status: string) =>
    error(409, 'PAYOUT_NOT_CANCELLABLE', 'This payout can no longer be cancelled.', { status }),
  operatorReviewDisabled: () =>
    error(403, 'PAYOUT_OPERATOR_REVIEW_DISABLED', 'Operator review of payouts is not enabled.'),
  operatorReviewPending: () =>
    error(409, 'PAYOUT_OPERATOR_REVIEW_PENDING', 'The Operator has not reviewed this payout yet.'),
  notRetryable: (status: string, reason?: string) =>
    error(409, 'PAYOUT_NOT_RETRYABLE', 'This payout cannot be retried.', {
      status,
      ...(reason && { reason }),
    }),
  overrideInvalid: (status: string, outcome: string) =>
    error(
      409,
      'PAYOUT_OVERRIDE_INVALID',
      `A payout that is ${status} cannot be forced to ${outcome}.`,
      {
        status,
        outcome,
      },
    ),
  webhookInvalid: () => error(401, 'PAYOUT_WEBHOOK_INVALID', 'The webhook could not be verified.'),

  destinationNotFound: () =>
    error(404, 'PAYOUT_DESTINATION_NOT_FOUND', 'Payout destination not found.'),
  destinationRequired: () =>
    error(422, 'PAYOUT_DESTINATION_REQUIRED', 'Add and verify a payout destination first.'),
  destinationNotVerified: (status: string) =>
    error(409, 'PAYOUT_DESTINATION_NOT_VERIFIED', 'The payout destination is not verified.', {
      status,
    }),
  destinationDuplicate: () =>
    error(409, 'PAYOUT_DESTINATION_DUPLICATE', 'This account is already registered.'),
  destinationTransition: (from: string, to: string) =>
    error(
      409,
      'PAYOUT_DESTINATION_INVALID_TRANSITION',
      `A destination cannot move from ${from} to ${to}.`,
      {
        from,
        to,
      },
    ),
  destinationInUse: () =>
    error(409, 'PAYOUT_DESTINATION_IN_USE', 'A payout in progress uses this destination.'),
};
