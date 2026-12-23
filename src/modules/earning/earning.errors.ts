/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const EarningErrors = {
  notFound: () => error(404, 'EARNING_NOT_FOUND', 'Earning not found.'),
  driverNotFound: () => error(404, 'EARNING_DRIVER_NOT_FOUND', 'Driver profile not found.'),
  invalidTransition: (from: string, to: string) =>
    error(409, 'EARNING_INVALID_TRANSITION', `An earning cannot move from ${from} to ${to}.`, {
      from,
      to,
    }),
  conflict: () =>
    error(
      409,
      'EARNING_OPERATION_CONFLICT',
      'The earning changed at the same time. Please try again.',
    ),
  notHoldable: () =>
    error(409, 'EARNING_NOT_HOLDABLE', 'Only an unpaid, unreserved earning can be placed on hold.'),
  notOnHold: () => error(409, 'EARNING_NOT_ON_HOLD', 'This earning is not on hold.'),
  adjustmentInvalid: (message: string) => error(422, 'EARNING_ADJUSTMENT_INVALID', message),
  idempotencyKeyRequired: () =>
    error(400, 'EARNING_IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required.'),
  idempotencyConflict: () =>
    error(
      409,
      'EARNING_IDEMPOTENCY_CONFLICT',
      'This Idempotency-Key was used for a different request.',
    ),

  policyNotFound: () => error(404, 'EARNING_POLICY_NOT_FOUND', 'Earning policy not found.'),
  policyInvalid: (message: string) => error(422, 'EARNING_POLICY_INVALID', message),
  policyTransition: (status: string) =>
    error(409, 'EARNING_POLICY_INVALID_TRANSITION', `A policy that is ${status} cannot do that.`, {
      status,
    }),
  policyEffectiveDate: () =>
    error(
      422,
      'EARNING_POLICY_EFFECTIVE_DATE_INVALID',
      'A policy cannot take effect in the past: earlier Rides keep the policy they had.',
    ),
  policyAdminApprovalRequired: () =>
    error(
      403,
      'EARNING_POLICY_ADMIN_APPROVAL_REQUIRED',
      'The platform pays this Driver, so an administrator has to activate or deactivate the policy.',
    ),
  policyManagementDisabled: () =>
    error(403, 'EARNING_POLICY_MANAGEMENT_DISABLED', 'Operator earning policies are not enabled.'),
};

/** Why a completed Ride has no earning yet. Stored on `DriverEarningIssue` and retried. */
export class EarningGenerationError extends Error {
  constructor(
    readonly code:
      | 'DRIVER_MISSING'
      | 'FINAL_FARE_MISSING'
      | 'FINAL_FARE_INVALID'
      | 'CURRENCY_UNSUPPORTED'
      | 'OPERATOR_CONTEXT_MISSING'
      | 'ASSOCIATION_INVALID'
      | 'POLICY_NOT_FOUND',
    message: string,
  ) {
    super(message);
  }
}
