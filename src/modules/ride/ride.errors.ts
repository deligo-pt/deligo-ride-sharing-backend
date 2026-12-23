import { AppError } from '../../utils/errors';

/**
 * Part 13 error codes. Clients may switch on `code`; never rename one.
 *
 * HTTP status is chosen so a client can distinguish "your request was wrong" (400) from "the Ride
 * is not in a state where this is possible" (409) and "you may not do this" (403).
 */
export const RideErrorCodes = {
  RIDE_NOT_FOUND: 'RIDE_NOT_FOUND',
  INVALID_RIDE_STATUS: 'INVALID_RIDE_STATUS',
  RIDE_ALREADY_ASSIGNED: 'RIDE_ALREADY_ASSIGNED',
  DRIVER_NOT_ELIGIBLE: 'DRIVER_NOT_ELIGIBLE',
  DRIVER_NOT_AVAILABLE: 'DRIVER_NOT_AVAILABLE',
  INVALID_PICKUP_LOCATION: 'INVALID_PICKUP_LOCATION',
  INVALID_DESTINATION: 'INVALID_DESTINATION',
  RIDE_CANCELLATION_NOT_ALLOWED: 'RIDE_CANCELLATION_NOT_ALLOWED',
  RIDE_ALREADY_COMPLETED: 'RIDE_ALREADY_COMPLETED',
  RIDE_ACCESS_DENIED: 'RIDE_ACCESS_DENIED',
  RIDE_ALREADY_STARTED: 'RIDE_ALREADY_STARTED',
  RIDE_ASSIGNMENT_FAILED: 'RIDE_ASSIGNMENT_FAILED',
  DUPLICATE_RIDE_REQUEST: 'DUPLICATE_RIDE_REQUEST',
  INVALID_RIDE_TRANSITION: 'INVALID_RIDE_TRANSITION',
  RIDE_OPERATION_CONFLICT: 'RIDE_OPERATION_CONFLICT',
  RIDE_SERVICE_UNAVAILABLE: 'RIDE_SERVICE_UNAVAILABLE',
  // Additive, narrower codes for validation cases the specification describes but does not name.
  RIDE_INVALID_PASSENGER_COUNT: 'RIDE_INVALID_PASSENGER_COUNT',
  RIDE_UNSUPPORTED_VEHICLE_CATEGORY: 'RIDE_UNSUPPORTED_VEHICLE_CATEGORY',
  RIDE_SERVICE_AREA_UNAVAILABLE: 'RIDE_SERVICE_AREA_UNAVAILABLE',
  PAYMENT_METHOD_REQUIRED: 'PAYMENT_METHOD_REQUIRED',
  PAYMENT_NOT_READY: 'PAYMENT_NOT_READY',
  RIDE_CASH_NOT_SUPPORTED: 'RIDE_CASH_NOT_SUPPORTED',
  RIDE_PAYMENT_REQUIRED: 'RIDE_PAYMENT_REQUIRED',
  RIDE_DRIVER_NOT_ASSIGNED: 'RIDE_DRIVER_NOT_ASSIGNED',
  RIDE_IDEMPOTENCY_KEY_REQUIRED: 'RIDE_IDEMPOTENCY_KEY_REQUIRED',
  RIDE_FINAL_TELEMETRY_INVALID: 'RIDE_FINAL_TELEMETRY_INVALID',
  RIDE_ARRIVAL_LOCATION_REQUIRED: 'RIDE_ARRIVAL_LOCATION_REQUIRED',
  RIDE_ARRIVAL_LOCATION_INVALID: 'RIDE_ARRIVAL_LOCATION_INVALID',
  RIDE_DRIVER_NOT_AT_PICKUP: 'RIDE_DRIVER_NOT_AT_PICKUP',
} as const;

export type RideErrorCode = (typeof RideErrorCodes)[keyof typeof RideErrorCodes];

const rideError = (
  code: RideErrorCode,
  message: string,
  statusCode: number,
  details?: unknown,
): AppError => new AppError(message, statusCode, code, details);

export const RideErrors = {
  notFound: (rideId?: string): AppError =>
    rideError(
      RideErrorCodes.RIDE_NOT_FOUND,
      'Ride not found',
      404,
      rideId ? { path: 'rideId', message: `No ride exists with id ${rideId}` } : undefined,
    ),

  invalidStatus: (status: string, operation: string): AppError =>
    rideError(
      RideErrorCodes.INVALID_RIDE_STATUS,
      `This operation is not allowed while the ride is ${status}.`,
      409,
      { path: 'status', message: `Cannot ${operation} a ride in status ${status}` },
    ),

  alreadyAssigned: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_ALREADY_ASSIGNED,
      'This ride already has an assigned driver.',
      409,
    ),

  driverNotEligible: (reasons: Array<{ code: string; message: string }> = []): AppError =>
    rideError(
      RideErrorCodes.DRIVER_NOT_ELIGIBLE,
      'This driver is not currently eligible to take rides.',
      403,
      reasons.length > 0 ? reasons : undefined,
    ),

  driverNotAvailable: (message = 'This driver is not available.'): AppError =>
    rideError(RideErrorCodes.DRIVER_NOT_AVAILABLE, message, 409),

  invalidPickup: (message = 'Pickup location is invalid.'): AppError =>
    rideError(RideErrorCodes.INVALID_PICKUP_LOCATION, message, 400),

  invalidDestination: (message = 'Destination is invalid.'): AppError =>
    rideError(RideErrorCodes.INVALID_DESTINATION, message, 400),

  cancellationNotAllowed: (message: string): AppError =>
    rideError(RideErrorCodes.RIDE_CANCELLATION_NOT_ALLOWED, message, 403),

  alreadyCompleted: (): AppError =>
    rideError(RideErrorCodes.RIDE_ALREADY_COMPLETED, 'This ride has already been completed.', 409),

  accessDenied: (message = 'You cannot access this ride.'): AppError =>
    rideError(RideErrorCodes.RIDE_ACCESS_DENIED, message, 403),

  alreadyStarted: (): AppError =>
    rideError(RideErrorCodes.RIDE_ALREADY_STARTED, 'This ride has already started.', 409),

  assignmentFailed: (message = 'Driver assignment failed.'): AppError =>
    rideError(RideErrorCodes.RIDE_ASSIGNMENT_FAILED, message, 409),

  duplicateRequest: (message = 'A duplicate ride request was detected.'): AppError =>
    rideError(RideErrorCodes.DUPLICATE_RIDE_REQUEST, message, 409),

  invalidTransition: (from: string, to: string): AppError =>
    rideError(
      RideErrorCodes.INVALID_RIDE_TRANSITION,
      `Invalid ride status transition: ${from} → ${to}.`,
      409,
    ),

  conflict: (message = 'The ride was modified by another request. Refresh and try again.'): AppError =>
    rideError(RideErrorCodes.RIDE_OPERATION_CONFLICT, message, 409),

  serviceUnavailable: (message = 'A service required to process this ride is unavailable.'): AppError =>
    rideError(RideErrorCodes.RIDE_SERVICE_UNAVAILABLE, message, 503),

  invalidPassengerCount: (message: string): AppError =>
    rideError(RideErrorCodes.RIDE_INVALID_PASSENGER_COUNT, message, 400),

  unsupportedVehicleCategory: (message: string): AppError =>
    rideError(RideErrorCodes.RIDE_UNSUPPORTED_VEHICLE_CATEGORY, message, 400),

  serviceAreaUnavailable: (message: string): AppError =>
    rideError(RideErrorCodes.RIDE_SERVICE_AREA_UNAVAILABLE, message, 400),

  paymentMethodRequired: (): AppError =>
    rideError(
      RideErrorCodes.PAYMENT_METHOD_REQUIRED,
      'A payment method reference is required for this ride.',
      400,
    ),

  paymentNotReady: (message: string): AppError =>
    rideError(RideErrorCodes.PAYMENT_NOT_READY, message, 409),

  cashNotSupported: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_CASH_NOT_SUPPORTED,
      'Cash is not accepted. Choose a card or your wallet.',
      422,
    ),

  paymentRequired: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_PAYMENT_REQUIRED,
      'This ride has not been paid for yet.',
      409,
    ),

  driverNotAssigned: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_DRIVER_NOT_ASSIGNED,
      'You are not the driver assigned to this ride.',
      403,
    ),

  idempotencyKeyRequired: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_IDEMPOTENCY_KEY_REQUIRED,
      'An Idempotency-Key header or idempotencyKey body field is required.',
      400,
    ),

  finalTelemetryInvalid: (message: string, details?: unknown): AppError =>
    rideError(RideErrorCodes.RIDE_FINAL_TELEMETRY_INVALID, message, 400, details),

  arrivalLocationRequired: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_ARRIVAL_LOCATION_REQUIRED,
      'A verified location is required to confirm arrival at the pickup location. Send lat/lng or update your location first.',
      400,
    ),

  arrivalLocationInvalid: (): AppError =>
    rideError(
      RideErrorCodes.RIDE_ARRIVAL_LOCATION_INVALID,
      'The arrival location is invalid.',
      400,
    ),

  driverNotAtPickup: (distanceKm: number, radiusKm: number): AppError =>
    rideError(
      RideErrorCodes.RIDE_DRIVER_NOT_AT_PICKUP,
      `You are ${distanceKm.toFixed(2)} km from the pickup location; arrival is only allowed within ${radiusKm} km.`,
      400,
      { distanceKm: Math.round(distanceKm * 100) / 100, radiusKm },
    ),
};

export { rideError };
