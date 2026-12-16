import { AppError } from '../../utils/errors';

export const DispatchErrorCodes = {
  DISPATCH_SESSION_NOT_FOUND: 'DISPATCH_SESSION_NOT_FOUND',
  DISPATCH_ATTEMPT_NOT_FOUND: 'DISPATCH_ATTEMPT_NOT_FOUND',
  OFFER_NOT_FOUND: 'OFFER_NOT_FOUND',
  OFFER_NOT_OWNED: 'OFFER_NOT_OWNED',
  OFFER_NOT_ACCEPTABLE: 'OFFER_NOT_ACCEPTABLE',
  OFFER_EXPIRED: 'OFFER_EXPIRED',
  OFFER_ALREADY_RESPONDED: 'OFFER_ALREADY_RESPONDED',
  DRIVER_NOT_AVAILABLE: 'DRIVER_NOT_AVAILABLE',
  DRIVER_NOT_ELIGIBLE: 'DRIVER_NOT_ELIGIBLE',
  DISPATCH_ACCESS_DENIED: 'DISPATCH_ACCESS_DENIED',
  DISPATCH_NOT_RETRYABLE: 'DISPATCH_NOT_RETRYABLE',
  DISPATCH_ALREADY_ACTIVE: 'DISPATCH_ALREADY_ACTIVE',
  DISPATCH_REDIS_UNAVAILABLE: 'DISPATCH_REDIS_UNAVAILABLE',
  DISPATCH_SERVICE_UNAVAILABLE: 'DISPATCH_SERVICE_UNAVAILABLE',
  DISPATCH_OPERATION_CONFLICT: 'DISPATCH_OPERATION_CONFLICT',
  DISPATCH_NO_ELIGIBLE_DRIVER: 'DISPATCH_NO_ELIGIBLE_DRIVER',
} as const;

export type DispatchErrorCode = (typeof DispatchErrorCodes)[keyof typeof DispatchErrorCodes];

const dispatchError = (
  code: DispatchErrorCode,
  message: string,
  statusCode: number,
  details?: unknown,
): AppError => new AppError(message, statusCode, code, details);

export const DispatchErrors = {
  sessionNotFound: (sessionId?: string): AppError =>
    dispatchError(
      DispatchErrorCodes.DISPATCH_SESSION_NOT_FOUND,
      'Dispatch session not found',
      404,
      sessionId ? { sessionId } : undefined,
    ),

  attemptNotFound: (rideId?: string): AppError =>
    dispatchError(
      DispatchErrorCodes.DISPATCH_ATTEMPT_NOT_FOUND,
      'No dispatch attempts exist for this ride',
      404,
      rideId ? { rideId } : undefined,
    ),

  offerNotFound: (): AppError =>
    dispatchError(DispatchErrorCodes.OFFER_NOT_FOUND, 'Dispatch offer not found', 404),

  offerNotOwned: (): AppError =>
    dispatchError(
      DispatchErrorCodes.OFFER_NOT_OWNED,
      'This dispatch offer does not belong to you',
      403,
    ),

  offerNotAcceptable: (message = 'This offer is no longer available.'): AppError =>
    dispatchError(DispatchErrorCodes.OFFER_NOT_ACCEPTABLE, message, 409),

  offerExpired: (): AppError =>
    dispatchError(
      DispatchErrorCodes.OFFER_EXPIRED,
      'This dispatch offer has expired.',
      409,
    ),

  offerAlreadyResponded: (message = 'You have already responded to this offer.'): AppError =>
    dispatchError(DispatchErrorCodes.OFFER_ALREADY_RESPONDED, message, 409),

  driverNotAvailable: (message = 'The driver is not available for dispatch.'): AppError =>
    dispatchError(DispatchErrorCodes.DRIVER_NOT_AVAILABLE, message, 409),

  driverNotEligible: (reasons?: unknown): AppError =>
    dispatchError(
      DispatchErrorCodes.DRIVER_NOT_ELIGIBLE,
      'The driver is not eligible for dispatch.',
      403,
      reasons,
    ),

  accessDenied: (message = 'You are not allowed to access this dispatch record.'): AppError =>
    dispatchError(DispatchErrorCodes.DISPATCH_ACCESS_DENIED, message, 403),

  notRetryable: (message: string): AppError =>
    dispatchError(DispatchErrorCodes.DISPATCH_NOT_RETRYABLE, message, 409),

  alreadyActive: (): AppError =>
    dispatchError(
      DispatchErrorCodes.DISPATCH_ALREADY_ACTIVE,
      'This ride already has an active dispatch session.',
      409,
    ),

  redisUnavailable: (): AppError =>
    dispatchError(
      DispatchErrorCodes.DISPATCH_REDIS_UNAVAILABLE,
      'Driver discovery is temporarily unavailable.',
      503,
    ),

  serviceUnavailable: (message = 'Dispatch service is temporarily unavailable.'): AppError =>
    dispatchError(DispatchErrorCodes.DISPATCH_SERVICE_UNAVAILABLE, message, 503),

  conflict: (message = 'The dispatch record was modified by another request.'): AppError =>
    dispatchError(DispatchErrorCodes.DISPATCH_OPERATION_CONFLICT, message, 409),

  noEligibleDriver: (message = 'No eligible driver is available for this ride.'): AppError =>
    dispatchError(DispatchErrorCodes.DISPATCH_NO_ELIGIBLE_DRIVER, message, 404),
};

export { dispatchError };
