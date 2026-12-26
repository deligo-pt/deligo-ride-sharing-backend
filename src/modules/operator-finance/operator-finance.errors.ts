/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const OperatorFinanceErrors = {
  operatorNotFound: () => error(404, 'OPERATOR_FINANCE_OPERATOR_NOT_FOUND', 'Operator not found.'),
  idempotencyKeyRequired: () =>
    error(
      400,
      'OPERATOR_FINANCE_IDEMPOTENCY_KEY_REQUIRED',
      'A valid Idempotency-Key header is required.',
    ),
  idempotencyConflict: () =>
    error(
      409,
      'OPERATOR_FINANCE_IDEMPOTENCY_CONFLICT',
      'This Idempotency-Key was used for a different request.',
    ),
  conflict: () =>
    error(
      409,
      'OPERATOR_FINANCE_CONFLICT',
      'The record changed at the same time. Please try again.',
    ),

  agreementNotFound: () => error(404, 'OPERATOR_AGREEMENT_NOT_FOUND', 'Agreement not found.'),
  agreementTransition: (from: string, to: string) =>
    error(
      409,
      'OPERATOR_AGREEMENT_INVALID_TRANSITION',
      `An agreement cannot move from ${from} to ${to}.`,
      { from, to },
    ),
  agreementOverlap: () =>
    error(
      409,
      'OPERATOR_AGREEMENT_OVERLAP',
      'Another agreement already applies to this Operator in that period.',
    ),
  agreementDates: () =>
    error(422, 'OPERATOR_AGREEMENT_DATES_INVALID', 'The effective dates are not valid.'),

  revenueNotFound: () => error(404, 'OPERATOR_REVENUE_NOT_FOUND', 'Revenue record not found.'),
  revenueTransition: (from: string, to: string) =>
    error(
      409,
      'OPERATOR_REVENUE_INVALID_TRANSITION',
      `Revenue cannot move from ${from} to ${to}.`,
      { from, to },
    ),
  adjustmentInvalid: (message: string) => error(422, 'OPERATOR_ADJUSTMENT_INVALID', message),
  chargebackInvalid: (message: string) => error(422, 'OPERATOR_CHARGEBACK_INVALID', message),

  holdNotFound: () => error(404, 'OPERATOR_HOLD_NOT_FOUND', 'Hold not found.'),
  holdNotAllowed: () =>
    error(
      409,
      'OPERATOR_HOLD_NOT_ALLOWED',
      'This revenue cannot be put on hold: it is settled, reversed or reserved by a settlement.',
    ),
  holdReleased: () => error(409, 'OPERATOR_HOLD_ALREADY_RELEASED', 'This hold was released.'),

  settlementDisabled: () =>
    error(403, 'OPERATOR_SETTLEMENT_DISABLED', 'Operator settlements are not enabled.'),
  selfServiceDisabled: () =>
    error(
      403,
      'OPERATOR_SETTLEMENT_SELF_SERVICE_DISABLED',
      'Operators cannot request or cancel settlements themselves.',
    ),
  payableNotRecognised: () =>
    error(
      403,
      'OPERATOR_PAYABLE_NOT_RECOGNISED',
      'The platform has not confirmed that it owes Operator revenue.',
    ),
  providerUnavailable: () =>
    error(503, 'OPERATOR_SETTLEMENT_PROVIDER_UNAVAILABLE', 'No settlement provider is available.'),
  operatorNotEligible: (status: string) =>
    error(
      403,
      'OPERATOR_SETTLEMENT_OPERATOR_NOT_ELIGIBLE',
      'This Operator cannot be settled now. What it is owed is unchanged.',
      { status },
    ),
  settlementNotFound: () => error(404, 'OPERATOR_SETTLEMENT_NOT_FOUND', 'Settlement not found.'),
  settlementTransition: (from: string, to: string) =>
    error(
      409,
      'OPERATOR_SETTLEMENT_INVALID_TRANSITION',
      `A settlement cannot move from ${from} to ${to}.`,
      { from, to },
    ),
  settlementOpen: () =>
    error(
      409,
      'OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS',
      'A settlement of this Operator is still in progress.',
    ),
  settlementOnHold: () =>
    error(409, 'OPERATOR_SETTLEMENT_ON_HOLD', 'A financial hold blocks this settlement.'),
  reconciliationRequired: () =>
    error(
      409,
      'OPERATOR_SETTLEMENT_RECONCILIATION_REQUIRED',
      'The financial records of this Operator must be reconciled first.',
    ),
  agreementNotValid: () =>
    error(
      409,
      'OPERATOR_SETTLEMENT_AGREEMENT_NOT_VALID',
      'The agreement behind some of this revenue is suspended.',
    ),
  insufficientBalance: (available: string) =>
    error(
      409,
      'OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE',
      'The available payable does not cover this settlement.',
      { available },
    ),
  partialDisabled: (available: string) =>
    error(
      422,
      'OPERATOR_SETTLEMENT_PARTIAL_NOT_ENABLED',
      'A settlement must cover the whole available payable.',
      { available },
    ),
  belowMinimum: (minimum: string) =>
    error(422, 'OPERATOR_SETTLEMENT_BELOW_MINIMUM', `The minimum settlement is ${minimum}.`, {
      minimum,
    }),
  configurationRequired: () =>
    error(
      422,
      'OPERATOR_SETTLEMENT_CONFIGURATION_REQUIRED',
      'No settlement configuration applies to this Operator.',
    ),
  notCancellable: (status: string) =>
    error(409, 'OPERATOR_SETTLEMENT_NOT_CANCELLABLE', 'It can no longer be cancelled.', { status }),
  notApprovable: (reason: string) =>
    error(
      409,
      'OPERATOR_SETTLEMENT_NOT_APPROVABLE',
      'The settlement no longer matches the financial records. Reject it.',
      { reason },
    ),
  notRetryable: (status: string, reason?: string) =>
    error(409, 'OPERATOR_SETTLEMENT_NOT_RETRYABLE', 'This settlement cannot be retried.', {
      status,
      ...(reason && { reason }),
    }),
  webhookInvalid: () =>
    error(401, 'OPERATOR_SETTLEMENT_WEBHOOK_INVALID', 'The webhook could not be verified.'),

  destinationNotFound: () =>
    error(404, 'OPERATOR_DESTINATION_NOT_FOUND', 'Settlement destination not found.'),
  destinationRequired: () =>
    error(422, 'OPERATOR_DESTINATION_REQUIRED', 'Add and verify a settlement destination first.'),
  destinationNotVerified: (status: string) =>
    error(409, 'OPERATOR_DESTINATION_NOT_VERIFIED', 'The settlement destination is not verified.', {
      status,
    }),
  destinationDuplicate: () =>
    error(409, 'OPERATOR_DESTINATION_DUPLICATE', 'This account is already registered.'),
  destinationTransition: (from: string, to: string) =>
    error(
      409,
      'OPERATOR_DESTINATION_INVALID_TRANSITION',
      `A destination cannot move from ${from} to ${to}.`,
      { from, to },
    ),
  destinationInUse: () =>
    error(409, 'OPERATOR_DESTINATION_IN_USE', 'A settlement in progress uses this destination.'),
};

export type RevenueIssueCode =
  | 'DRIVER_MISSING'
  | 'OPERATOR_MISSING'
  | 'ASSOCIATION_INVALID'
  | 'FINAL_FARE_MISSING'
  | 'FINAL_FARE_INVALID'
  | 'CURRENCY_UNSUPPORTED'
  | 'PAYMENT_MISSING'
  | 'PAYMENT_INVALID'
  | 'DRIVER_EARNING_MISSING'
  | 'DRIVER_EARNING_INVALID'
  | 'AGREEMENT_NOT_FOUND'
  | 'AGREEMENT_SUSPENDED'
  | 'AGREEMENT_AMBIGUOUS'
  | 'ALLOCATION_INVALID';

/** Revenue cannot be calculated from the current records. Recorded and retried, never guessed (§6.4). */
export class RevenueCalculationError extends Error {
  constructor(
    readonly code: RevenueIssueCode,
    message: string,
  ) {
    super(message);
  }
}
