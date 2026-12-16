import { AppError } from '../../utils/errors';

const locationError = (
  code: string,
  message: string,
  statusCode = 400,
  details?: unknown,
): AppError => new AppError(message, statusCode, code, details);

export const LocationErrors = {
  notFound: (message = 'Driver location not found'): AppError =>
    locationError('LOCATION_NOT_FOUND', message, 404),

  driverProfileNotFound: (): AppError =>
    locationError('LOCATION_DRIVER_NOT_FOUND', 'Driver profile not found.', 404),

  driverAccountInactive: (): AppError =>
    locationError('LOCATION_DRIVER_INACTIVE', 'Your driver account is not active.', 403),

  trackingNotAuthorized: (message = 'Location tracking is not authorized for this Driver.'): AppError =>
    locationError('LOCATION_TRACKING_NOT_AUTHORIZED', message, 403),

  trackingRevoked: (message = 'Location tracking authorization has been revoked.'): AppError =>
    locationError('LOCATION_TRACKING_REVOKED', message, 403),

  trackingDisabled: (): AppError =>
    locationError('LOCATION_TRACKING_DISABLED', 'Location sharing is disabled in your preferences.', 409),

  driverOffline: (): AppError =>
    locationError(
      'LOCATION_DRIVER_OFFLINE',
      'Location updates are only accepted while the Driver is operationally online or on an active Ride.',
      409,
    ),

  activeRideRequiresTracking: (): AppError =>
    locationError(
      'LOCATION_TRACKING_REQUIRED_FOR_ACTIVE_RIDE',
      'Location tracking cannot be disabled while a Ride is active.',
      409,
    ),

  invalidPayload: (message = 'Invalid location payload.', details?: unknown): AppError =>
    locationError('LOCATION_INVALID', message, 400, details),

  invalidCoordinate: (): AppError =>
    locationError('LOCATION_INVALID_COORDINATES', 'Latitude or longitude is out of range.', 400),

  invalidTimestamp: (message = 'The location timestamp is invalid.'): AppError =>
    locationError('LOCATION_INVALID_TIMESTAMP', message, 400),

  staleTimestamp: (message = 'The location timestamp is too old.'): AppError =>
    locationError('LOCATION_STALE_UPDATE', message, 400),

  inaccurateGps: (accuracy: number, maxAccuracy: number): AppError =>
    locationError(
      'LOCATION_ACCURACY_TOO_LOW',
      `GPS accuracy ${accuracy}m is outside the accepted maximum of ${maxAccuracy}m.`,
      400,
      { accuracy, maxAccuracyMeters: maxAccuracy },
    ),

  invalidSpeed: (speed: number, maxSpeed: number): AppError =>
    locationError(
      'LOCATION_INVALID_SPEED',
      `Speed ${speed} km/h is outside the acceptable range.`,
      400,
      { speed, maxSpeedKmh: maxSpeed },
    ),

  invalidHeading: (heading: number): AppError =>
    locationError('LOCATION_INVALID_HEADING', `Heading ${heading} must be between 0 and 360.`, 400),

  duplicateUpdate: (): AppError =>
    locationError('LOCATION_DUPLICATE_UPDATE', 'This location update was already received.', 409),

  outOfOrderUpdate: (): AppError =>
    locationError('LOCATION_OUT_OF_ORDER_UPDATE', 'The location update is older than the latest location.', 409),

  sequenceConflict: (): AppError =>
    locationError('LOCATION_SEQUENCE_CONFLICT', 'The location sequence conflicts with the latest accepted update.', 409),

  cacheUnavailable: (): AppError =>
    locationError(
      'LOCATION_CACHE_UNAVAILABLE',
      'The latest location cache is temporarily unavailable; freshness was not extended.',
      503,
    ),

  rideNotFound: (): AppError =>
    locationError('RIDE_NOT_FOUND', 'Ride not found.', 404),

  trackingAccessDenied: (message = 'You are not allowed to track this Ride.'): AppError =>
    locationError('RIDE_TRACKING_ACCESS_DENIED', message, 403),

  trackingNotAvailable: (message = 'Live tracking is not available for this Ride.'): AppError =>
    locationError('RIDE_TRACKING_UNAVAILABLE', message, 409),

  trackingRoomJoinDenied: (reason: string): AppError =>
    locationError('RIDE_TRACKING_JOIN_DENIED', reason, 403),

  invalidPickup: (message = 'Pickup coordinates are invalid.'): AppError =>
    locationError('LOCATION_INVALID_PICKUP', message, 400),

  invalidGeofence: (message = 'Geofence definition is invalid.'): AppError =>
    locationError('GEOFENCE_INVALID', message, 400),

  geofenceNotFound: (): AppError =>
    locationError('GEOFENCE_NOT_FOUND', 'Geofence not found.', 404),

  driverNotAssociated: (): AppError =>
    locationError('DRIVER_NOT_FOUND', 'Driver not found or not associated with your Operator.', 404),
};
