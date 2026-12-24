/* eslint-disable @typescript-eslint/explicit-function-return-type -- concise error factory helpers are contextually typed */
import { AppError } from '../../utils/errors';

const error = (statusCode: number, code: string, message: string, details?: unknown): AppError =>
  new AppError(message, statusCode, code, details);

export const PaymentErrors = {
  customerInvalid: () =>
    error(403, 'PAYMENT_CUSTOMER_INVALID', 'An active Customer profile is required.'),
  rideNotFound: () => error(404, 'PAYMENT_RIDE_NOT_FOUND', 'Ride not found.'),
  rideNotPayable: () =>
    error(409, 'PAYMENT_RIDE_NOT_PAYABLE', 'This ride has ended without a trip to pay for.'),
  notRequired: () =>
    error(409, 'PAYMENT_NOT_REQUIRED', 'This ride is free: there is nothing to pay.'),
  paymentNotFound: () => error(404, 'PAYMENT_NOT_FOUND', 'Payment not found.'),
  accessDenied: () =>
    error(403, 'PAYMENT_ACCESS_DENIED', 'You do not have permission to access this payment.'),
  amountInvalid: (message = 'Payment amount is invalid.') =>
    error(400, 'PAYMENT_AMOUNT_INVALID', message),
  amountMismatch: () =>
    error(400, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount does not match the authoritative fare.'),
  currencyMismatch: () =>
    error(
      400,
      'PAYMENT_CURRENCY_MISMATCH',
      'Payment currency does not match the authoritative fare.',
    ),
  currencyUnsupported: (currency: string) =>
    error(400, 'PAYMENT_CURRENCY_UNSUPPORTED', `Currency ${currency} is not supported.`),
  methodUnsupported: (message = 'This payment method is not enabled.') =>
    error(422, 'PAYMENT_METHOD_UNSUPPORTED', message),
  methodInvalid: (message = 'Payment method is invalid.') =>
    error(400, 'PAYMENT_METHOD_INVALID', message),
  methodNotFound: () => error(404, 'PAYMENT_METHOD_NOT_FOUND', 'Payment method not found.'),
  methodInactive: () => error(409, 'PAYMENT_METHOD_INACTIVE', 'This payment method is not active.'),
  methodAlreadyRegistered: () =>
    error(409, 'PAYMENT_METHOD_ALREADY_REGISTERED', 'This payment method is already registered.'),
  sensitiveCardDataForbidden: () =>
    error(
      400,
      'PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN',
      'Raw card data cannot be sent to or stored by this service.',
    ),
  idempotencyConflict: () =>
    error(
      409,
      'PAYMENT_IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for a different payment request.',
    ),
  invalidTransition: (from: string, to: string) =>
    error(409, 'PAYMENT_INVALID_TRANSITION', `Payment cannot transition from ${from} to ${to}.`),
  notRetryable: (message = 'This payment is not eligible for retry.') =>
    error(409, 'PAYMENT_NOT_RETRYABLE', message),
  alreadyPaid: () => error(409, 'PAYMENT_ALREADY_PAID', 'This payment has already been completed.'),
  authorizationRequired: () =>
    error(409, 'PAYMENT_AUTHORIZATION_REQUIRED', 'A valid payment authorization is required.'),
  authorizationExpired: () =>
    error(409, 'PAYMENT_AUTHORIZATION_EXPIRED', 'The payment authorization has expired.'),
  captureExceedsAuthorization: () =>
    error(
      409,
      'PAYMENT_CAPTURE_EXCEEDS_AUTHORIZATION',
      'The final fare exceeds the authorized amount and requires an approved additional flow.',
    ),
  fareNotAvailable: () =>
    error(409, 'PAYMENT_FARE_NOT_AVAILABLE', 'The authoritative fare is not available yet.'),
  sessionExpired: () => error(409, 'PAYMENT_SESSION_EXPIRED', 'The payment session has expired.'),
  processingUncertain: () =>
    error(
      409,
      'PAYMENT_PROCESSING_UNCERTAIN',
      'The previous payment operation is still being confirmed. Please reconcile before retrying.',
    ),
  capabilityUnsupported: (operation?: string) =>
    error(
      422,
      'PAYMENT_CAPABILITY_UNSUPPORTED',
      operation
        ? `The selected payment provider does not support ${operation}.`
        : 'The selected payment provider does not support this operation.',
    ),
  providerUnknown: (provider: string) =>
    error(400, 'PAYMENT_PROVIDER_UNKNOWN', `Unknown payment provider ${provider}.`),
  gatewayInvalidResponse: () =>
    error(
      502,
      'PAYMENT_GATEWAY_INVALID_RESPONSE',
      'The payment provider returned an invalid response.',
    ),
  refundNotFound: () => error(404, 'PAYMENT_REFUND_NOT_FOUND', 'Payment refund not found.'),
  refundAmountInvalid: (message = 'Refund amount is invalid.') =>
    error(400, 'PAYMENT_REFUND_AMOUNT_INVALID', message),
  refundExceedsRefundable: () =>
    error(
      409,
      'PAYMENT_REFUND_EXCEEDS_REFUNDABLE',
      'Refund amount exceeds the remaining refundable balance.',
    ),
  refundNotAllowed: (message = 'This payment cannot be refunded.') =>
    error(409, 'PAYMENT_REFUND_NOT_ALLOWED', message),
  refundIdempotencyKeyRequired: () =>
    error(
      400,
      'PAYMENT_REFUND_IDEMPOTENCY_KEY_REQUIRED',
      'An Idempotency-Key header (1-128 characters) is required to initiate a refund.',
    ),
  refundIdempotencyConflict: () =>
    error(
      409,
      'PAYMENT_REFUND_IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for a different refund request.',
    ),
  refundCapabilityUnsupported: (operation = 'refunds') =>
    error(
      422,
      'PAYMENT_REFUND_CAPABILITY_UNSUPPORTED',
      `The selected payment provider does not support ${operation}.`,
    ),
  webhookUnknownProvider: (provider: string) =>
    error(404, 'PAYMENT_WEBHOOK_UNKNOWN_PROVIDER', `Unknown payment provider ${provider}.`),
  webhookInvalidSignature: () =>
    error(401, 'PAYMENT_WEBHOOK_INVALID_SIGNATURE', 'Webhook signature verification failed.'),
  webhookInvalidPayload: (message = 'Webhook payload is invalid.') =>
    error(400, 'PAYMENT_WEBHOOK_INVALID_PAYLOAD', message),
  webhookUnsupported: () =>
    error(422, 'PAYMENT_WEBHOOK_UNSUPPORTED', 'This provider does not support verified webhooks.'),
  reconciliationNotFound: () =>
    error(404, 'PAYMENT_RECONCILIATION_NOT_FOUND', 'Reconciliation record not found.'),
  reconciliationInvalid: (message = 'Reconciliation request is invalid.') =>
    error(400, 'PAYMENT_RECONCILIATION_INVALID', message),
  providerUnavailable: () =>
    error(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'The payment provider is temporarily unavailable.'),
  gatewayFailure: (code: string, message: string) =>
    error(502, 'PAYMENT_GATEWAY_ERROR', message, { providerCode: code }),
};
