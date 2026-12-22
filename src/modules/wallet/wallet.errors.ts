/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';
import { WALLET_IDEMPOTENCY_KEY_MAX_LENGTH } from './wallet.constant';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const WalletErrors = {
  notFound: () => error(404, 'WALLET_NOT_FOUND', 'Wallet not found.'),
  accessDenied: () =>
    error(403, 'WALLET_ACCESS_DENIED', 'You do not have permission to access this wallet.'),
  notActive: (status: string) =>
    error(409, 'WALLET_NOT_ACTIVE', `This wallet is ${status.toLowerCase()} and cannot do that.`, {
      status,
    }),
  insufficientBalance: () =>
    error(409, 'WALLET_INSUFFICIENT_BALANCE', 'Insufficient wallet balance.'),
  currencyMismatch: () =>
    error(400, 'WALLET_CURRENCY_MISMATCH', 'The currency does not match the wallet currency.'),
  currencyUnsupported: (currency: string) =>
    error(400, 'WALLET_CURRENCY_UNSUPPORTED', `Currency ${currency} is not supported.`),
  amountInvalid: (message = 'The amount is invalid.') =>
    error(400, 'WALLET_AMOUNT_INVALID', message),
  topUpDisabled: () =>
    error(403, 'WALLET_TOP_UP_DISABLED', 'Wallet top-up is not enabled.'),
  paymentDisabled: () =>
    error(403, 'WALLET_PAYMENT_DISABLED', 'Paying with the wallet is not enabled.'),
  splitPaymentDisabled: () =>
    error(403, 'WALLET_SPLIT_PAYMENT_DISABLED', 'Split payment is not enabled.'),
  topUpAmountOutOfRange: (min: string, max: string) =>
    error(400, 'WALLET_TOP_UP_AMOUNT_OUT_OF_RANGE', `The top-up amount must be between ${min} and ${max}.`, {
      min,
      max,
    }),
  maxBalanceExceeded: (max: string) =>
    error(409, 'WALLET_MAX_BALANCE_EXCEEDED', `The top-up would exceed the maximum wallet balance of ${max}.`, {
      max,
    }),
  idempotencyKeyRequired: () =>
    error(400, 'WALLET_IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key is required.'),
  idempotencyKeyInvalid: () =>
    error(
      400,
      'WALLET_IDEMPOTENCY_KEY_INVALID',
      `The Idempotency-Key must be between 1 and ${WALLET_IDEMPOTENCY_KEY_MAX_LENGTH} characters.`,
    ),
  idempotencyConflict: () =>
    error(
      409,
      'WALLET_IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for a different wallet request.',
    ),
  transactionNotFound: () => error(404, 'WALLET_TRANSACTION_NOT_FOUND', 'Wallet transaction not found.'),
  transactionNotReversible: (message = 'This transaction cannot be reversed.') =>
    error(409, 'WALLET_TRANSACTION_NOT_REVERSIBLE', message),
  transactionInvalidTransition: (from: string, to: string) =>
    error(409, 'WALLET_TRANSACTION_INVALID_TRANSITION', `A ${from} transaction cannot become ${to}.`),
  reservationNotFound: () => error(404, 'WALLET_RESERVATION_NOT_FOUND', 'Wallet reservation not found.'),
  reservationNotActive: (status: string) =>
    error(409, 'WALLET_RESERVATION_NOT_ACTIVE', `The reservation is already ${status.toLowerCase()}.`, {
      status,
    }),
  reservationAmountMismatch: () =>
    error(409, 'WALLET_RESERVATION_AMOUNT_MISMATCH', 'The amount does not match the reservation.'),
  refundInvalid: (message: string) => error(422, 'WALLET_REFUND_INVALID', message),
  refundExceedsRefundable: (remaining: string) =>
    error(
      409,
      'WALLET_REFUND_EXCEEDS_REFUNDABLE',
      'The refund exceeds the remaining refundable amount.',
      { remaining },
    ),
  originalTransactionInvalid: () =>
    error(404, 'WALLET_ORIGINAL_TRANSACTION_INVALID', 'The original wallet transaction was not found.'),
  adjustmentNotFound: () => error(404, 'WALLET_ADJUSTMENT_NOT_FOUND', 'Wallet adjustment not found.'),
  adjustmentInvalid: (message: string) => error(422, 'WALLET_ADJUSTMENT_INVALID', message),
  statusUnchanged: (status: string) =>
    error(409, 'WALLET_STATUS_UNCHANGED', `The wallet is already ${status.toLowerCase()}.`),
  statusTransitionInvalid: (from: string, to: string) =>
    error(409, 'WALLET_STATUS_TRANSITION_INVALID', `A ${from} wallet cannot become ${to}.`),
  closeBlocked: (message: string) => error(409, 'WALLET_CLOSE_BLOCKED', message),
  paymentRideNotFound: () => error(404, 'WALLET_PAYMENT_RIDE_NOT_FOUND', 'Ride not found.'),
  paymentAlreadyExists: () =>
    error(409, 'WALLET_PAYMENT_ALREADY_EXISTS', 'This ride already has a payment.'),
  paymentAmountInvalid: (message: string) => error(400, 'WALLET_PAYMENT_AMOUNT_INVALID', message),
  ledgerUnbalanced: () =>
    error(500, 'LEDGER_JOURNAL_UNBALANCED', 'The ledger journal does not balance.'),
  ledgerAccountMissing: (code: string) =>
    error(500, 'LEDGER_ACCOUNT_NOT_FOUND', `Ledger account ${code} is not configured.`),
  ledgerAccountInactive: (code: string) =>
    error(409, 'LEDGER_ACCOUNT_INACTIVE', `Ledger account ${code} is not active.`),
  ledgerCurrencyMismatch: () =>
    error(400, 'LEDGER_CURRENCY_MISMATCH', 'Every ledger line must use the journal currency.'),
  ledgerTransactionNotFound: () =>
    error(404, 'LEDGER_TRANSACTION_NOT_FOUND', 'Ledger transaction not found.'),
  ledgerIdempotencyConflict: () =>
    error(409, 'LEDGER_IDEMPOTENCY_CONFLICT', 'This ledger idempotency key was already used for a different journal.'),
  instructionInvalid: (message: string) => error(422, 'WALLET_INSTRUCTION_INVALID', message),
};
