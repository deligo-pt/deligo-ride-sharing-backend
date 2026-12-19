import { AppError } from '../../utils/errors';

/** Part 16 error codes. Clients switch on `code`; never rename one. */
export const PricingErrorCodes = {
  PRICING_CONFIG_NOT_FOUND: 'PRICING_CONFIG_NOT_FOUND',
  PRICING_CONFIG_NOT_APPLICABLE: 'PRICING_CONFIG_NOT_APPLICABLE',
  PRICING_CONFIG_INVALID: 'PRICING_CONFIG_INVALID',
  PRICING_CONFIG_VERSION_CONFLICT: 'PRICING_CONFIG_VERSION_CONFLICT',
  PRICING_CONFIG_NOT_EDITABLE: 'PRICING_CONFIG_NOT_EDITABLE',
  PRICING_CONFIG_CONFLICT: 'PRICING_CONFIG_CONFLICT',
  PRICING_CONFIG_SCOPE_CONFLICT: 'PRICING_CONFIG_SCOPE_CONFLICT',
  PRICING_CONFIG_ALREADY_ACTIVE: 'PRICING_CONFIG_ALREADY_ACTIVE',
  PRICING_CONFIG_LAST_ACTIVE: 'PRICING_CONFIG_LAST_ACTIVE',
  PRICING_CONFIG_EFFECTIVE_DATE_INVALID: 'PRICING_CONFIG_EFFECTIVE_DATE_INVALID',
  PRICING_CURRENCY_INVALID: 'PRICING_CURRENCY_INVALID',

  FARE_QUOTE_NOT_FOUND: 'FARE_QUOTE_NOT_FOUND',
  FARE_QUOTE_EXPIRED: 'FARE_QUOTE_EXPIRED',
  FARE_QUOTE_NOT_ACTIVE: 'FARE_QUOTE_NOT_ACTIVE',
  FARE_QUOTE_ALREADY_CONSUMED: 'FARE_QUOTE_ALREADY_CONSUMED',
  FARE_QUOTE_ACCESS_DENIED: 'FARE_QUOTE_ACCESS_DENIED',
  FARE_QUOTE_INVALID_DISTANCE: 'FARE_QUOTE_INVALID_DISTANCE',
  FARE_QUOTE_INVALID_DURATION: 'FARE_QUOTE_INVALID_DURATION',
  FARE_QUOTE_ROUTE_UNAVAILABLE: 'FARE_QUOTE_ROUTE_UNAVAILABLE',
  FARE_QUOTE_INVALID_LOCATION: 'FARE_QUOTE_INVALID_LOCATION',
  FARE_QUOTE_ROUTE_MISMATCH: 'FARE_QUOTE_ROUTE_MISMATCH',
  FARE_QUOTE_DISCOUNT_INVALID: 'FARE_QUOTE_DISCOUNT_INVALID',
  FARE_QUOTE_SERVICE_TYPE_INVALID: 'FARE_QUOTE_SERVICE_TYPE_INVALID',
  FARE_QUOTE_SERVICE_AREA_MISMATCH: 'FARE_QUOTE_SERVICE_AREA_MISMATCH',

  FARE_FINAL_NOT_FOUND: 'FARE_FINAL_NOT_FOUND',
  FARE_FINAL_ALREADY_EXISTS: 'FARE_FINAL_ALREADY_EXISTS',
  FARE_FINAL_RIDE_NOT_COMPLETED: 'FARE_FINAL_RIDE_NOT_COMPLETED',
  FARE_DISTANCE_INVALID: 'FARE_DISTANCE_INVALID',
  FARE_DISTANCE_UNVERIFIED: 'FARE_DISTANCE_UNVERIFIED',
  FARE_DISTANCE_EXCESSIVE: 'FARE_DISTANCE_EXCESSIVE',
  FARE_DISTANCE_DEVIATION: 'FARE_DISTANCE_DEVIATION',
  FARE_DURATION_INVALID: 'FARE_DURATION_INVALID',
  FARE_DURATION_EXCESSIVE: 'FARE_DURATION_EXCESSIVE',
  FARE_DURATION_DEVIATION: 'FARE_DURATION_DEVIATION',
  FARE_WAITING_INVALID: 'FARE_WAITING_INVALID',
  FARE_TOLLS_INVALID: 'FARE_TOLLS_INVALID',
  FARE_CALCULATION_REVIEW_REQUIRED: 'FARE_CALCULATION_REVIEW_REQUIRED',
  FARE_CALCULATION_FAILED: 'FARE_CALCULATION_FAILED',

  FARE_ADJUSTMENT_NOT_FOUND: 'FARE_ADJUSTMENT_NOT_FOUND',
  FARE_ADJUSTMENT_INVALID: 'FARE_ADJUSTMENT_INVALID',
  FARE_ADJUSTMENT_REASON_REQUIRED: 'FARE_ADJUSTMENT_REASON_REQUIRED',
  FARE_ADJUSTMENT_AMOUNT_INVALID: 'FARE_ADJUSTMENT_AMOUNT_INVALID',
  FARE_ADJUSTMENT_FARE_REQUIRED: 'FARE_ADJUSTMENT_FARE_REQUIRED',
  FARE_ADJUSTMENT_DUPLICATE: 'FARE_ADJUSTMENT_DUPLICATE',
  FARE_ADJUSTMENT_NOT_ALLOWED: 'FARE_ADJUSTMENT_NOT_ALLOWED',
} as const;

export type PricingErrorCode = (typeof PricingErrorCodes)[keyof typeof PricingErrorCodes];

export const pricingError = (
  code: PricingErrorCode,
  message: string,
  statusCode = 400,
  details?: unknown,
): AppError => new AppError(message, statusCode, code, details);

export const PricingErrors = {
  configNotFound: (id?: string): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_NOT_FOUND,
      'Pricing configuration not found',
      404,
      id ? { pricingConfigId: id } : undefined,
    ),

  configNotApplicable: (details?: unknown): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_NOT_APPLICABLE,
      'No active pricing configuration is applicable to this request.',
      409,
      details,
    ),

  configInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.PRICING_CONFIG_INVALID, message, 400, details),

  configNotEditable: (): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_NOT_EDITABLE,
      'Only a DRAFT pricing configuration can be edited. Create a new version instead.',
      409,
    ),

  configConflict: (): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_CONFLICT,
      'The pricing configuration was modified by another request. Refresh and try again.',
      409,
    ),

  configScopeConflict: (message: string): AppError =>
    pricingError(PricingErrorCodes.PRICING_CONFIG_SCOPE_CONFLICT, message, 409),

  configAlreadyActive: (): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_ALREADY_ACTIVE,
      'The pricing configuration is already active.',
      409,
    ),

  configLastActive: (): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CONFIG_LAST_ACTIVE,
      'This is the only active pricing configuration for its scope. Activate a replacement first; deactivating it would leave the scope unpriced.',
      409,
    ),

  configEffectiveDateInvalid: (message: string): AppError =>
    pricingError(PricingErrorCodes.PRICING_CONFIG_EFFECTIVE_DATE_INVALID, message, 400),

  currencyInvalid: (currency: string): AppError =>
    pricingError(
      PricingErrorCodes.PRICING_CURRENCY_INVALID,
      `Currency ${currency} is not configured as supported for pricing.`,
      400,
    ),

  quoteNotFound: (): AppError =>
    pricingError(PricingErrorCodes.FARE_QUOTE_NOT_FOUND, 'Fare quote not found', 404),

  quoteExpired: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_EXPIRED,
      'This fare quote has expired. Request a new fare estimate.',
      409,
    ),

  quoteNotActive: (status: string): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_NOT_ACTIVE,
      `This fare quote cannot be used because it is ${status}.`,
      409,
    ),

  quoteAlreadyConsumed: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_ALREADY_CONSUMED,
      'This fare quote has already been used for a Ride.',
      409,
    ),

  quoteAccessDenied: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_ACCESS_DENIED,
      'You do not have access to this fare quote.',
      403,
    ),

  quoteRouteUnavailable: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_ROUTE_UNAVAILABLE,
      'Route information is temporarily unavailable. Please try again.',
      503,
    ),

  quoteInvalidLocation: (message: string): AppError =>
    pricingError(PricingErrorCodes.FARE_QUOTE_INVALID_LOCATION, message, 400),

  serviceTypeInvalid: (serviceType: string): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_SERVICE_TYPE_INVALID,
      'The requested service type is not available.',
      400,
      { serviceType },
    ),

  serviceAreaMismatch: (serviceAreaId: string): AppError =>
    pricingError(
      PricingErrorCodes.FARE_QUOTE_SERVICE_AREA_MISMATCH,
      'The pickup location is not inside the requested service area.',
      400,
      { serviceAreaId },
    ),

  quoteRouteMismatch: (message: string): AppError =>
    pricingError(PricingErrorCodes.FARE_QUOTE_ROUTE_MISMATCH, message, 400),

  distanceInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DISTANCE_INVALID, message, 400, details),

  distanceExcessive: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DISTANCE_EXCESSIVE, message, 400, details),

  distanceDeviation: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DISTANCE_DEVIATION, message, 400, details),

  distanceUnverified: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DISTANCE_UNVERIFIED, message, 422, details),

  durationInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DURATION_INVALID, message, 400, details),

  durationExcessive: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DURATION_EXCESSIVE, message, 400, details),

  durationDeviation: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_DURATION_DEVIATION, message, 400, details),

  waitingInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_WAITING_INVALID, message, 400, details),

  tollsInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_TOLLS_INVALID, message, 400, details),

  reviewRequired: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_CALCULATION_REVIEW_REQUIRED, message, 422, details),

  finalNotFound: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_FINAL_NOT_FOUND,
      'Final fare not found for this Ride.',
      404,
    ),

  adjustmentNotFound: (): AppError =>
    pricingError(PricingErrorCodes.FARE_ADJUSTMENT_NOT_FOUND, 'Fare adjustment not found', 404),

  adjustmentInvalid: (message: string, details?: unknown): AppError =>
    pricingError(PricingErrorCodes.FARE_ADJUSTMENT_INVALID, message, 400, details),

  adjustmentReasonRequired: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_ADJUSTMENT_REASON_REQUIRED,
      'An adjustment reason is required.',
      400,
    ),

  adjustmentAmountInvalid: (message: string): AppError =>
    pricingError(PricingErrorCodes.FARE_ADJUSTMENT_AMOUNT_INVALID, message, 400),

  adjustmentFareRequired: (): AppError =>
    pricingError(
      PricingErrorCodes.FARE_ADJUSTMENT_FARE_REQUIRED,
      'A final fare must exist before an adjustment can be recorded.',
      409,
    ),

  adjustmentNotAllowed: (message: string): AppError =>
    pricingError(PricingErrorCodes.FARE_ADJUSTMENT_NOT_ALLOWED, message, 403),
};
